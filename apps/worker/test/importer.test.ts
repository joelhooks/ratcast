import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import { scratchStack, withProviders } from "@alchemy.run/test/Core";
import { NodeServices } from "@effect/platform-node";
import { runRatcast } from "@ratcast/cli/command";
import { renderFeed } from "@ratcast/feed/rss";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { expect } from "vitest";

import RatcastTestWorker from "./fixtures/RatcastTestWorker.ts";
import {
  auth,
  harness,
  jsonBody,
  ratcast,
  settingsFor,
  token,
  tokenConfig,
  waitFor,
} from "./support.ts";

const { test } = harness("importer");

const local = Layer.mergeAll(
  NodeServices.layer,
  Digest.layerWebCrypto,
  FetchHttpClient.layer
);

const cli = (args: readonly string[], methods: string[] = []) =>
  runRatcast([...args, "--token", token]).pipe(
    Effect.updateService(
      HttpClient.HttpClient,
      HttpClient.mapRequest((request) => {
        methods.push(request.method);

        return request;
      })
    ),
    Effect.provide(local),
    Effect.exit
  );

const privateInput = process.env.RATCAST_TEST_BUNDLE_ROOT;

// @effect-diagnostics-next-line globalDate:off -- The platform formatter independently checks the feed's HTTP-style date.
const httpDate = (millis: number) => new Date(millis).toUTCString();

const bundleMetadata = Schema.fromJsonString(
  Schema.Struct({
    slug: Schema.String,
    title: Schema.String,
    guest: Schema.Struct({ name: Schema.String }),
    published: Schema.String,
    explicit: Schema.optional(Schema.Boolean),
  })
);

const fakeBundle = Effect.fn("Test.fakeBundle")(function* fakeBundle(
  root: string,
  id: number,
  broken: boolean
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const dir = path.join(root, `bundle-${id}`);
  yield* fs.makeDirectory(dir);
  const audio = new Uint8Array([1, 2, 3, id]);
  yield* fs.writeFile(path.join(dir, "audio.mp3"), audio);
  yield* fs.writeFileString(
    path.join(dir, "chapters.json"),
    JSON.stringify({
      version: "1.2.0",
      chapters: [{ startTime: 0, title: "Opening" }],
    })
  );
  yield* fs.writeFileString(
    path.join(dir, "episode.srt"),
    "1\n00:00:00,000 --> 00:00:01,000\nHello\n"
  );
  yield* fs.writeFileString(
    path.join(dir, "episode.vtt"),
    "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello\n"
  );
  yield* fs.writeFileString(
    path.join(dir, "metadata.json"),
    JSON.stringify({
      schema: "podcast-desk.ratcast-bundle.v2",
      slug: `episode-${id}`,
      title: id === 1 ? "Example guest on podcast feeds" : "Podcast feeds",
      notes: "Generated notes.",
      episode: id,
      explicit: id === 1 ? false : undefined,
      guest: { name: "Example guest" },
      host: { name: "Example host" },
      published: `2026-10-0${id}T12:13:14+00:00`,
      youtube_url: `https://video.example.test/watch?v=${id}`,
      duration_seconds: 15.3,
      audio: {
        file: "audio.mp3",
        bytes: audio.length,
        sha256: broken
          ? "0".repeat(64)
          : yield* digest.digestHex(Digest.sha256, audio),
      },
      files: {
        audio: "audio.mp3",
        chapters: "chapters.json",
        srt: "episode.srt",
        vtt: "episode.vtt",
      },
    })
  );

  return dir;
});

const verifyCorrections = Effect.fn("Test.verifyCorrections")(
  function* verifyCorrections(
    api: ReturnType<typeof ratcast>,
    show: string,
    rows: readonly (typeof bundleMetadata.Type)[],
    args: readonly string[],
    live: Effect.Success<ReturnType<ReturnType<typeof ratcast>["state"]>>
  ) {
    const corrected = rows[0]?.slug;
    const withdrawn = rows[1]?.slug;

    const previous = live.episodes.find(({ id }) => id === corrected);

    if (
      corrected === undefined ||
      withdrawn === undefined ||
      previous === undefined
    ) {
      throw new Error("Need two bundles");
    }

    const explicit = !previous.explicit;

    expect(
      (yield* api.command("CorrectEpisode", show, "correct-explicit", {
        episodeId: corrected,
        correction: { explicit },
      })).status
    ).toBe(200);

    const stale = yield* Schema.decodeUnknownEffect(Schema.Json)({
      episode: previous,
      importPolicy: "protect-corrections",
    });

    const rejected = yield* api.command(
      "PutEpisode",
      show,
      "stale-import",
      stale
    );

    expect(rejected.status).toBe(422);
    expect(rejected.text).toContain("PublishedTextProtected");

    const explicitReplay: string[] = [];

    expect(Exit.isSuccess(yield* cli([...args, "--yes"], explicitReplay))).toBe(
      true
    );
    expect(explicitReplay).toEqual(["GET"]);
    expect(
      (yield* api.state(show)).episodes.find(({ id }) => id === corrected)
        ?.explicit
    ).toBe(explicit);

    expect(
      (yield* api.command("CorrectEpisode", show, "correct", {
        episodeId: corrected,
        correction: {
          title: "Operator correction",
          notes: "Corrected notes",
        },
      })).status
    ).toBe(200);
    expect(
      (yield* api.command("WithdrawEpisode", show, "withdraw", {
        episodeId: withdrawn,
      })).status
    ).toBe(200);
    expect(
      (yield* api.command("Publish", show, "corrected-release", {
        releaseId: "second",
      })).status
    ).toBe(200);
    yield* waitFor(
      "corrected release",
      api.reconcile().pipe(Effect.andThen(api.state(show))),
      (state) => state.live === 2,
      20_000
    );
    const protectedTrace: string[] = [];
    expect(Exit.isSuccess(yield* cli([...args, "--yes"], protectedTrace))).toBe(
      true
    );
    expect(protectedTrace).toEqual(["GET"]);
    expect(
      (yield* api.state(show)).episodes.find(({ id }) => id === corrected)
        ?.title
    ).toBe("Operator correction");
    expect(
      Exit.isSuccess(yield* cli([...args, "--yes", "--overwrite-corrections"]))
    ).toBe(true);
    const overwritten = yield* api.state(show);
    expect(overwritten.episodes.find(({ id }) => id === corrected)?.title).toBe(
      live.episodes.find(({ id }) => id === corrected)?.title
    );
    expect(overwritten.withdrawn).toContain(withdrawn);
    expect((yield* api.call(`/shows/${show}/feed.xml`)).text).toContain(
      "Operator correction"
    );
  }
);

test.provider(
  "I1/I2/I3/I4/I5/I7: import, publish, replay and restore exact feed bytes",
  (stack) =>
    Effect.gen(function* importer() {
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- Scratch deploy closes provider errors locally.
      const source = yield* stack.deploy(RatcastTestWorker).pipe(Effect.orDie);
      const base = yield* Effect.fromNullishOr(source.url).pipe(Effect.orDie);
      expect(["localhost", "127.0.0.1", "[::1]"]).toContain(
        new URL(base).hostname
      );
      const api = ratcast(base);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const scratch = yield* fs.makeTempDirectoryScoped({
        prefix: "ratcast-parity-",
      });

      const show = "import-demo";
      const broken = yield* fakeBundle(scratch, 3, true);

      const generated = [
        yield* fakeBundle(scratch, 1, false),
        yield* fakeBundle(scratch, 2, false),
      ];

      const bundles =
        privateInput === undefined
          ? generated
          : (yield* fs.readDirectory(privateInput))
              .filter((name) => /^\d{2}-/u.test(name))
              .toSorted()
              .map((name) => path.join(privateInput, name));

      expect(bundles).toHaveLength(privateInput === undefined ? 2 : 6);

      const rows: (typeof bundleMetadata.Type)[] = [];

      for (const dir of bundles) {
        rows.push(
          yield* Schema.decodeEffect(bundleMetadata)(
            yield* fs.readFileString(path.join(dir, "metadata.json"))
          )
        );
      }

      expect(yield* api.seed(show, [])).toEqual([200, 201]);
      expect(
        (yield* api.command("UpdateShow", show, "https-public-base", {
          settings: {
            ...settingsFor(show, "https://podcasts.example.test"),
            explicit: true,
          },
        })).status
      ).toBe(200);

      const args = [
        "import",
        ...bundles,
        "--url",
        base,
        "--show",
        show,
        "--title-with-guest",
      ];

      const invalidTrace: string[] = [];
      expect(
        Exit.isFailure(
          yield* cli(
            [
              "import",
              ...bundles,
              broken,
              "--url",
              base,
              "--show",
              show,
              "--yes",
            ],
            invalidTrace
          )
        )
      ).toBe(true);
      expect(invalidTrace).toEqual([]);
      const dryTrace: string[] = [];
      expect(Exit.isSuccess(yield* cli(args, dryTrace))).toBe(true);
      expect(dryTrace).toEqual(["GET"]);
      expect(Exit.isSuccess(yield* cli([...args, "--yes"]))).toBe(true);
      const drafts = yield* api.state(show);
      expect(drafts.episodes).toHaveLength(rows.length);
      expect(drafts.live).toBe(0);

      for (const row of rows) {
        const title = row.title
          .toLowerCase()
          .includes(row.guest.name.toLowerCase())
          ? row.title
          : `${row.title} with ${row.guest.name}`;

        const imported = drafts.episodes.find(({ id }) => id === row.slug);

        expect(imported).toMatchObject({
          title,
          explicit: row.explicit ?? true,
        });
      }

      const [draft] = drafts.episodes;
      expect(
        (yield* api.call(`/media/${show}/${draft?.transcripts?.[0]?.key}`, {
          method: "HEAD",
        })).status
      ).toBe(404);
      const replayTrace: string[] = [];
      expect(Exit.isSuccess(yield* cli([...args, "--yes"], replayTrace))).toBe(
        true
      );
      expect(replayTrace).toEqual(["GET"]);
      expect(
        (yield* api.command("Publish", show, "import-release", {
          releaseId: "first",
        })).status
      ).toBe(200);

      const live = yield* waitFor(
        "import release",
        api.reconcile().pipe(Effect.andThen(api.state(show))),
        (state) => state.live === 1,
        20_000
      );

      const rss = yield* api.call(`/shows/${show}/feed.xml`);
      expect(rss.status).toBe(200);

      const newest = rows.toSorted(
        (a, b) => Date.parse(b.published) - Date.parse(a.published)
      );

      expect(live.manifest?.episodes.map(({ guid }) => guid)).toEqual(
        newest.map(({ slug }) => `${show}:${slug}`)
      );
      expect(
        live.manifest?.episodes.map(({ publishedAt }) => publishedAt)
      ).toEqual(newest.map(({ published }) => Date.parse(published)));

      for (const tag of [
        "podcast:chapters",
        "podcast:episode",
        "itunes:episode",
        "podcast:person",
      ]) {
        expect(rss.text).toContain(`<${tag}`);
      }

      expect(rss.text).toContain('role="guest"');
      expect(rss.text).toContain('role="host"');

      for (const episode of live.manifest?.episodes ?? []) {
        expect(episode.transcripts).toHaveLength(2);
        expect(rss.text).toContain(
          `<pubDate>${httpDate(episode.publishedAt)}</pubDate>`
        );

        for (const file of [
          { key: episode.chaptersKey, type: "application/json+chapters" },
          ...(episode.transcripts ?? []),
          { key: episode.audioKey, type: "audio/mpeg" },
        ]) {
          const response = yield* api.call(`/media/${show}/${file.key}`, {
            method: file.type === "audio/mpeg" ? "HEAD" : "GET",
          });

          expect(response.status).toBe(200);
          expect(response.headers["content-type"]).toBe(file.type);
        }
      }

      const publishedReplay: string[] = [];
      expect(
        Exit.isSuccess(yield* cli([...args, "--yes"], publishedReplay))
      ).toBe(true);
      expect(publishedReplay).toEqual(["GET"]);

      const dir = path.join(scratch, "backup");
      expect(
        Exit.isSuccess(yield* cli(["backup", show, dir, "--url", base]))
      ).toBe(true);

      const options = {
        dev: true,
        sidecar: false,
        stage: `ratcast_restore_${process.pid}`,
        providers: Layer.mergeAll(
          Cloudflare.providers(),
          DomainCloudflare.providers()
        ),
      };

      const destination = scratchStack(options, "importer-restore");
      yield* Effect.gen(function* roundTrip() {
        // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- Scratch deploy closes provider errors locally.
        const worker = yield* destination
          .deploy(RatcastTestWorker)
          .pipe(Effect.orDie);

        const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);
        expect(["localhost", "127.0.0.1", "[::1]"]).toContain(
          new URL(url).hostname
        );
        expect(url).not.toBe(base);
        const target = ratcast(url);
        expect((yield* target.call(`/shows/${show}/feed.xml`)).status).toBe(
          404
        );
        expect(Exit.isSuccess(yield* cli(["restore", dir, "--to", url]))).toBe(
          true
        );
        expect((yield* target.call(`/shows/${show}/feed.xml`)).text).toBe(
          rss.text
        );
        expect((yield* target.state(show)).manifest).toEqual(live.manifest);
        yield* target.reconcile();
        expect((yield* target.call("/__test/announce/announce")).text).toBe(
          '{"index":0,"podping":0}'
        );
        expect(
          (yield* target.call(`/media/${show}/${draft?.audioKey}`, {
            method: "HEAD",
          })).status
        ).toBe(200);
      }).pipe(
        // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider failure types; cleanup never escapes the test.
        Effect.ensuring(destination.destroy().pipe(Effect.ignore)),
        (effect) => withProviders(effect, options, destination.name)
      );

      yield* verifyCorrections(api, show, rows, args, live);
    }).pipe(
      Effect.scoped,
      Effect.provide(local),
      Effect.provideService(ConfigProvider.ConfigProvider, tokenConfig)
    ),
  150_000
);

test.provider(
  "Backup and restore custody, generic API exclusion, and tampered XML",
  (stack) =>
    Effect.gen(function* backupCustody() {
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- Scratch deploy closes provider errors locally.
      const worker = yield* stack.deploy(RatcastTestWorker).pipe(Effect.orDie);

      const api = ratcast(
        yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie)
      );

      const expiry = (yield* Clock.currentTimeMillis) + 120_000;
      const credentials = [{}];

      for (const show of ["source", "other"]) {
        const issued = yield* api.call("/admin/grants", {
          method: "POST",
          headers: { ...auth, "content-type": "application/json" },
          body: jsonBody({
            label: "Backup negative control",
            shows: [show],
            actions: ["read", "prepare"],
            expiresAt: expiry,
          }),
        });

        expect(issued.status).toBe(201);

        const { secret } = yield* Schema.decodeEffect(
          Schema.fromJsonString(Schema.Struct({ secret: Schema.String }))
        )(issued.text);

        credentials.push({ authorization: `Bearer ${secret}` });
      }

      for (const headers of credentials) {
        for (const [method, route] of [
          ["GET", "/admin/show-state/source"],
          ["GET", "/admin/media/source/cover.png"],
          ["HEAD", "/admin/media/source/cover.png"],
          ["PUT", "/admin/media/source/cover.png"],
          ["GET", "/admin/backup/source/media"],
          ["GET", "/admin/backup/source/feeds/1"],
          ["PUT", "/admin/backup/source/feeds/1"],
          ["POST", "/admin/restore/source"],
          ["POST", "/api/RestoreShow"],
        ] as const) {
          expect(
            (yield* api.call(route, { method, headers })).status,
            `${method} ${route}`
          ).toBe(401);
        }
      }

      expect(yield* api.seed("source", ["one"])).toEqual([200, 201, 201, 200]);

      for (const generation of [1, 2]) {
        const releaseId = `generation-${generation}`;
        expect(
          (yield* api.command("Publish", "source", releaseId, { releaseId }))
            .status
        ).toBe(200);
        yield* waitFor(
          releaseId,
          api.reconcile().pipe(Effect.andThen(api.state("source"))),
          (state) => state.live === generation,
          20_000
        );
      }

      const source = yield* api.state("source");
      expect(
        (yield* api.call("/api/RestoreShow", {
          method: "POST",
          headers: { ...auth, "content-type": "application/json" },
          body: new TextEncoder().encode(
            JSON.stringify({
              target: "bypass",
              commandId: "direct-restore",
              input: { state: source },
            })
          ),
        })).status
      ).toBe(404);
      expect((yield* api.state("bypass")).settings).toBeNull();
      expect(
        (yield* api.call("/admin/restore/bad-json", {
          method: "POST",
          headers: { ...auth, "content-type": "application/json" },
          body: new TextEncoder().encode("{"),
        })).status
      ).toBe(400);

      for (const tampered of [1, 2]) {
        const slug = `tampered-${tampered}`;

        if (source.manifest === null) {
          throw new Error("Expected a committed manifest");
        }

        const manifest = { ...source.manifest, slug };
        const state = { ...source, manifest };
        expect(
          (yield* api.upload(slug, "cover.png", "image/png", 512)).status
        ).toBe(201);
        expect(
          (yield* api.upload(slug, "episodes/one.mp3", "audio/mpeg", 4096, 30))
            .status
        ).toBe(201);

        for (const generation of [1, 2]) {
          const original = renderFeed({ ...manifest, generation });

          const corrupt =
            generation === 1 ? "<rss><channel></rss>" : `${original}\n`;

          const body = new TextEncoder().encode(
            generation === tampered ? corrupt : original
          );

          expect(
            (yield* api.call(`/admin/backup/${slug}/feeds/${generation}`, {
              method: "PUT",
              headers: auth,
              body,
            })).status
          ).toBe(204);
        }

        const restore = yield* api.call(`/admin/restore/${slug}`, {
          method: "POST",
          headers: { ...auth, "content-type": "application/json" },
          body: new TextEncoder().encode(JSON.stringify({ state })),
        });

        expect(restore.status).toBe(400);
        expect(restore.text).toContain(
          tampered === 1 ? "not valid RSS XML" : "does not match its manifest"
        );
        expect((yield* api.call(`/shows/${slug}/feed.xml`)).status).toBe(404);
        expect((yield* api.state(slug)).settings).toBeNull();
        expect(
          (yield* api.command("CreateShow", slug, "start-over", {
            settings: settingsFor(slug, api.url),
          })).status
        ).toBe(409);
      }
    }).pipe(Effect.provideService(ConfigProvider.ConfigProvider, tokenConfig)),
  150_000
);

test.provider(
  "I6: announce retries only the failed provider after commit",
  (stack) =>
    Effect.gen(function* announce() {
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- Scratch deploy closes provider errors locally.
      const worker = yield* stack.deploy(RatcastTestWorker).pipe(Effect.orDie);
      const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);
      const api = ratcast(url);
      const show = "announce";
      expect(yield* api.seed(show, ["one"])).toEqual([200, 201, 201, 200]);
      expect(
        (yield* api.command("UpdateShow", show, "public-base", {
          settings: settingsFor(show, "https://podcasts.example.test"),
        })).status
      ).toBe(200);
      expect(
        (yield* api.command("Publish", show, "announce-release", {
          releaseId: "first",
        })).status
      ).toBe(200);
      const read = api.call("/__test/announce/announce");
      yield* waitFor(
        "initial announce attempts",
        read,
        ({ text }) => text === '{"index":1,"podping":1}',
        15_000
      );
      const before = yield* api.call(`/shows/${show}/feed.xml`);
      expect(before.status).toBe(200);
      yield* api.reconcile();
      expect((yield* read).text).toBe('{"index":2,"podping":1}');
      yield* api.reconcile();
      expect((yield* read).text).toBe('{"index":2,"podping":1}');
      expect((yield* api.call(`/shows/${show}/feed.xml`)).text).toBe(
        before.text
      );
    }).pipe(Effect.provideService(ConfigProvider.ConfigProvider, tokenConfig)),
  150_000
);
