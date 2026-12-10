import { NodeServices } from "@effect/platform-node";
import { runRatcast } from "@ratcast/cli/command";
import { feedAddress, podcastGuid } from "@ratcast/cli/guid";
import { checkFeedXml } from "@ratcast/cli/verify";
import type { PodcastState } from "@ratcast/domain/Podcast/PodcastState";
import { renderFeed } from "@ratcast/feed/rss";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { expect } from "vitest";

import RatcastTestWorker, { brokenShow } from "./fixtures/RatcastTestWorker.ts";
import { lateFeed, olderFeed } from "./fixtures/TestRoutes.ts";
import { harness, ratcast, token, tokenConfig, waitFor } from "./support.ts";

const { test } = harness("cases");

const faults = process.env.RATCAST_FAULTS === "1";

const reconciles = process.env.RATCAST_SKIP_RECONCILE !== "1";

const scratchDir = `${process.env.TMPDIR ?? "."}/ratcast-cases-${process.pid}`;

const goldenFile = new URL("golden/s1-feed.xml", import.meta.url).pathname;

const cliServices = Layer.mergeAll(
  NodeServices.layer,
  FetchHttpClient.layer,
  Digest.layerWebCrypto
);

const cli = (args: readonly string[]) =>
  runRatcast(args).pipe(Effect.provide(cliServices), Effect.exit);

type Api = ReturnType<typeof ratcast>;

const remoteFor = (api: Api) => ["--url", api.url, "--token", token];

const testcase = (
  name: string,
  run: (api: Api) => Effect.Effect<void>,
  options: { readonly fault?: boolean } = {}
) => {
  test.provider.skipIf(options.fault === true && !faults)(
    name,
    (stack) =>
      Effect.gen(function* testcaseBody() {
        // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors; the local test closes them with orDie.
        const worker = yield* stack
          .deploy(RatcastTestWorker)
          .pipe(Effect.orDie);

        const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);

        expect(["localhost", "127.0.0.1", "[::1]"]).toContain(
          new URL(url).hostname
        );
        yield* run(ratcast(url));
      }).pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, tokenConfig)
      ),
    180_000
  );
};

const reconcileOnce = (api: Api) =>
  reconciles
    ? api.reconcile().pipe(
        Effect.flatMap((reply) =>
          Effect.sync(() => {
            expect(reply.status).toBe(200);
          })
        )
      )
    : Effect.void;

const liveFeed = (api: Api, slug: string) =>
  api.call(`/shows/${slug}/feed.xml`);

const liveSnapshot = (api: Api, slug: string) =>
  api.state(slug).pipe(Effect.map((state) => state.manifest));

const publishThroughCli = (api: Api, slug: string) =>
  Effect.gen(function* publishing() {
    const dir = scratchDir;
    const remote = ["--url", api.url, "--token", token];

    const steps = [
      ["fixtures", "--out", dir],
      ["media", "put", ...remote, slug, `${dir}/cover.png`],
      [
        "media",
        "put",
        ...remote,
        "--key",
        "episodes/tone.mp3",
        slug,
        `${dir}/tone.mp3`,
      ],
      [
        "show",
        "create",
        ...remote,
        "--title",
        "Ratcast Tone Test",
        "--description",
        "Thirty seconds of a 440 Hz tone, for checking the feed.",
        "--author",
        "Ratcast",
        "--owner-name",
        "Ratcast",
        "--owner-email",
        ["ratcast", "example.com"].join(String.fromCodePoint(64)),
        "--cover",
        "cover.png",
        slug,
      ],
      [
        "episode",
        "put",
        ...remote,
        "--title",
        "Tone one",
        "--notes",
        "A steady 440 Hz tone.",
        "--audio",
        "episodes/tone.mp3",
        slug,
        "tone-1",
      ],
      ["publish", ...remote, "--at", "2026-01-01T00:00:00Z", slug, "r-1"],
    ];

    for (const step of steps) {
      const exit = yield* cli(step);
      expect(
        Exit.isSuccess(exit),
        `ratcast ${step.join(" ")}: ${String(exit)}`
      ).toBe(true);
    }

    return yield* waitFor(
      `${slug} live`,
      api.state(slug),
      (s) => s.live === 1,
      20_000
    );
  });

testcase(
  "S1 happy path through the CLI: verify passes, feed equals the golden file",
  (api) =>
    Effect.gen(function* s1() {
      const state = yield* publishThroughCli(api, "s1");
      expect(state.releases.map((release) => release.status)).toEqual([
        "committed",
      ]);

      const verified = yield* cli(["verify", api.url, "s1"]);
      expect(Exit.isSuccess(verified), String(verified)).toBe(true);

      const feed = yield* liveFeed(api, "s1");

      const guid = yield* podcastGuid(feedAddress(api.url, "s1")).pipe(
        Effect.provide(Digest.layerWebCrypto)
      );

      const length = state.episodes[0]?.length ?? 0;

      const normalized = feed.text
        .replaceAll(api.url.replace(/\/+$/u, ""), "{{BASE}}")
        .replaceAll(guid, "{{GUID}}")
        .replaceAll(
          ["ratcast", "example.com"].join(String.fromCodePoint(64)),
          "{{OWNER_EMAIL}}"
        )
        .replaceAll(`length="${length}"`, 'length="{{LENGTH}}"');

      const fs = yield* FileSystem.FileSystem;

      if (process.env.RATCAST_UPDATE_GOLDEN === "1") {
        yield* fs.writeFileString(goldenFile, normalized).pipe(Effect.orDie);
      }

      expect(normalized).toBe(
        yield* fs.readFileString(goldenFile).pipe(Effect.orDie)
      );
    }).pipe(Effect.provide(NodeServices.layer))
);

testcase(
  "S9 a CLI-published feed parses and carries every required tag; enclosures match their objects",
  (api) =>
    Effect.gen(function* s9() {
      yield* publishThroughCli(api, "s9");
      const feed = yield* liveFeed(api, "s9");
      expect(feed.status).toBe(200);

      const check = checkFeedXml(feed.text);
      expect(check.problems).toEqual([]);
      expect(check.items).toBe(1);
      expect(check.enclosures).toHaveLength(1);

      const broken = checkFeedXml(
        feed.text.replaceAll("itunes:explicit>", "itunes:rating>")
      );

      expect(broken.problems).toContain("the channel lacks <itunes:explicit>");
      expect(
        checkFeedXml(feed.text.replace("</channel>", "")).problems[0]
      ).toMatch(/not well-formed/u);

      for (const enclosure of check.enclosures) {
        const head = yield* api.call(new URL(enclosure.url).pathname, {
          method: "HEAD",
        });

        expect(head.status).toBe(200);
        expect(head.headers["content-length"]).toBe(String(enclosure.length));
        expect(head.headers["content-type"]).toBe(enclosure.type);
      }
    })
);

testcase(
  "S4 outbox drain killed holding its lease: one reconcile tick commits generation 1 with one feed put",
  (api) =>
    Effect.gen(function* s4() {
      expect(yield* api.seed("s4", ["e1"])).toEqual([200, 201, 201, 200]);
      yield* api.command("Publish", "s4", "fault-c3", { releaseId: "r-1" });

      const probe = yield* waitFor(
        "S4 drain killed",
        api.probe("s4"),
        (seen) => seen?.c3 === "fired",
        10_000
      );

      const stuck = yield* api.state("s4");
      expect(probe?.lease).not.toBeNull();
      expect(probe?.outbox.length).toBeGreaterThan(0);
      expect(stuck.releases.map((r) => r.status)).toEqual(["pending"]);
      expect(stuck.live).toBe(0);
      expect((yield* api.calls("s4"))["put-1"]).toBeUndefined();

      yield* reconcileOnce(api);

      const state = yield* waitFor(
        "S4 live",
        api.state("s4"),
        (s) => s.live === 1,
        15_000
      );

      expect(state.releases.map((r) => r.status)).toEqual(["committed"]);
      expect((yield* api.calls("s4"))["put-1"]).toBe(1);
      expect((yield* liveFeed(api, "s4")).headers["x-ratcast-generation"]).toBe(
        "1"
      );
    }),
  { fault: true }
);

testcase(
  "S5 scheduled wake lost after its arming marker: a tick after the due time fires the release once",
  (api) =>
    Effect.gen(function* s5() {
      expect(yield* api.seed("s5", ["e1"])).toEqual([200, 201, 201, 200]);
      const dueAt = (yield* Clock.currentTimeMillis) + 3000;

      const scheduled = yield* api.command(
        "SchedulePublish",
        "s5",
        "schedule-s5",
        {
          releaseId: "fault-c4",
          dueAt,
        }
      );

      expect(scheduled.status).toBe(200);

      const probe = yield* waitFor(
        "S5 arming killed",
        api.probe("s5"),
        (seen) => seen?.c4 === "fired",
        10_000
      );

      yield* waitFor(
        "S5 past the due time",
        Clock.currentTimeMillis,
        (now) => now >= dueAt + 1500,
        10_000
      );

      const stuck = yield* api.state("s5");
      expect(probe?.armed.map(([name]) => name)).toEqual([
        "armed:activate:s5:fault-c4",
      ]);
      expect(probe?.scheduled).toEqual([]);
      expect(stuck.schedules.map((intent) => intent.outcome)).toEqual([
        "waiting",
      ]);
      expect(stuck.releases).toEqual([]);

      yield* reconcileOnce(api);

      const state = yield* waitFor(
        "S5 live",
        api.state("s5"),
        (s) => s.live === 1,
        15_000
      );

      const settled = yield* waitFor(
        "S5 schedule accepted",
        api.state("s5"),
        (s) => s.schedules[0]?.outcome === "accepted",
        10_000
      );

      expect(settled.releases.map((r) => [r.releaseId, r.status])).toEqual([
        ["fault-c4", "committed"],
      ]);
      expect(settled.schedules.map((intent) => intent.outcome)).toEqual([
        "accepted",
      ]);
      expect(state.releases[0]?.dueAt).toBe(dueAt);
      expect((yield* api.calls("s5"))["put-1"]).toBe(1);
    }),
  { fault: true }
);

testcase(
  "S6 killed after the feed put, before its journal: replay HEADs identical bytes and commits once",
  (api) =>
    Effect.gen(function* s6() {
      expect(yield* api.seed("s6", ["e1"])).toEqual([200, 201, 201, 200]);
      expect(
        (yield* api.command("Publish", "s6", "publish-s6", {
          releaseId: "fault-c5",
        })).status
      ).toBe(200);

      const state = yield* waitFor(
        "S6 live",
        api.state("s6"),
        (s) => s.live === 1,
        30_000
      );

      expect(state.releases.map((r) => [r.status, r.round])).toEqual([
        ["committed", 1],
      ]);

      const calls = yield* api.calls("s6");
      expect(calls["put-1"]).toBe(1);
      expect(calls["head-1"]).toBe(3);

      const snapshot = yield* liveSnapshot(api, "s6");
      expect(snapshot?.generation).toBe(1);
      expect((yield* liveFeed(api, "s6")).text).toBe(
        snapshot === null ? "" : renderFeed(snapshot)
      );
    }),
  { fault: true }
);

testcase(
  "S7 a second publish during the first, then a late generation-1 put: generation 2 stays live",
  (api) =>
    Effect.gen(function* s7() {
      expect(yield* api.seed("s7", ["e1"])).toEqual([200, 201, 201, 200]);
      expect((yield* api.fault("s7", "hold", true)).status).toBe(200);
      expect(
        (yield* api.command("Publish", "s7", "publish-s7-1", {
          releaseId: "r-1",
        })).status
      ).toBe(200);
      yield* waitFor(
        "S7 gen-1 put started",
        api.calls("s7"),
        (c) => c["put-1"] === 1,
        10_000
      );

      const second = yield* api.upload(
        "s7",
        "episodes/e2.mp3",
        "audio/mpeg",
        4096
      );

      expect(second.status).toBe(201);

      const draft = yield* api.command("PutEpisode", "s7", "episode-s7-e2", {
        episode: {
          id: "e2",
          guid: "ratcast:test:e2",
          title: "Episode e2",
          notes: "Notes for e2.",
          audioKey: "episodes/e2.mp3",
          audioType: "audio/mpeg",
          length: 4096,
          duration: 30,
          explicit: false,
          type: "full",
        },
      });

      expect(draft.status).toBe(200);
      expect(
        (yield* api.command("Publish", "s7", "publish-s7-2", {
          releaseId: "r-2",
        })).status
      ).toBe(200);

      const overlapping = yield* waitFor(
        "S7 second release accepted",
        api.state("s7"),
        (s) => s.releases.length === 2,
        10_000
      );

      expect(overlapping.releases.map((r) => [r.generation, r.status])).toEqual(
        [
          [1, "pending"],
          [2, "pending"],
        ]
      );
      expect(overlapping.live).toBe(0);
      const generationOne = overlapping.releases[0]?.snapshot ?? null;
      expect(generationOne?.generation).toBe(1);
      const during = yield* api.calls("s7");
      expect(during["put-2"]).toBeUndefined();
      expect(during["head-2"]).toBeUndefined();

      expect((yield* api.fault("s7", "hold", false)).status).toBe(200);
      yield* waitFor("S7 live 2", api.state("s7"), (s) => s.live === 2, 20_000);

      const snapshot = yield* liveSnapshot(api, "s7");
      expect(snapshot?.generation).toBe(2);
      const expected = snapshot === null ? "" : renderFeed(snapshot);
      const before = yield* liveFeed(api, "s7");
      expect(before.headers["x-ratcast-generation"]).toBe("2");
      expect(before.text).toBe(expected);

      if (generationOne === null) {
        return yield* Effect.die(
          new Error("S7 lost its generation-1 snapshot")
        );
      }

      const late = yield* api.latePut("s7", generationOne);
      expect(JSON.parse(late.text)).toEqual({
        adapterWritten: false,
        overwritten: true,
      });

      for (const method of ["GET", "HEAD"] as const) {
        const after = yield* api.call("/shows/s7/feed.xml", { method });
        expect(after.headers["x-ratcast-generation"]).toBe("2");
        expect(after.text).toBe(method === "GET" ? expected : "");
        expect(after.text).not.toContain(lateFeed);
      }

      const calls = yield* api.calls("s7");
      expect([calls["put-1"], calls["put-2"]]).toEqual([1, 1]);

      return yield* Effect.void;
    })
);

testcase(
  "S8 every R2 put fails: exhausted on Podcast; after the fault clears a redrive commits once",
  (api) =>
    Effect.gen(function* s8() {
      expect(yield* api.seed("s8", ["e1"])).toEqual([200, 201, 201, 200]);
      expect((yield* api.fault("s8", "fail-put", true)).status).toBe(200);
      expect(
        (yield* api.command("Publish", "s8", "publish-s8", {
          releaseId: "r-1",
        })).status
      ).toBe(200);

      const exhausted = yield* waitFor(
        "S8 exhausted",
        api.state("s8"),
        (s) => s.releases[0]?.status === "exhausted",
        30_000
      );

      expect(exhausted.releases[0]?.reason).toContain("ObjectStoreUnavailable");
      const attempts = (yield* api.calls("s8"))["put-1"] ?? 0;
      expect(attempts).toBe(4);
      expect((yield* liveFeed(api, "s8")).status).toBe(404);

      expect((yield* api.fault("s8", "fail-put", false)).status).toBe(200);
      const report = yield* api.reconcile();
      expect(JSON.parse(report.text)).toMatchObject({
        exhausted: ["s8/r-1"],
        started: [],
      });
      expect((yield* api.state("s8")).live).toBe(0);

      const redriven = yield* cli(["redrive", ...remoteFor(api), "s8", "r-1"]);
      expect(Exit.isSuccess(redriven), String(redriven)).toBe(true);

      const state = yield* waitFor(
        "S8 live",
        api.state("s8"),
        (s) => s.live === 1,
        20_000
      );

      expect(state.releases.map((r) => [r.status, r.round])).toEqual([
        ["committed", 2],
      ]);
      expect((yield* api.calls("s8"))["put-1"]).toBe(attempts + 1);

      const again = yield* api.command("Redrive", "s8", "redrive-s8-2", {
        releaseId: "r-1",
      });

      expect(again.status).toBe(409);
      expect((yield* liveFeed(api, "s8")).status).toBe(200);
    })
);

const missingEpisode = {
  id: "e2",
  guid: "ratcast:test:e2",
  title: "Episode e2",
  notes: "Notes for e2.",
  audioKey: "episodes/missing.mp3",
  audioType: "audio/mpeg",
  length: 4096,
  duration: 30,
  explicit: false,
  type: "full",
};

testcase(
  "S10 a dead release no longer blocks the show: abandon it through the CLI and the next generation commits",
  (api) =>
    Effect.gen(function* s10() {
      expect(yield* api.seed("s10", ["e1"])).toEqual([200, 201, 201, 200]);
      expect(
        (yield* api.command("PutEpisode", "s10", "episode-s10-e2", {
          episode: missingEpisode,
        })).status
      ).toBe(200);
      expect(
        (yield* api.command("Publish", "s10", "publish-s10-1", {
          releaseId: "r-1",
        })).status
      ).toBe(200);

      const dead = yield* waitFor(
        "S10 exhausted at once",
        api.state("s10"),
        (s) => s.releases[0]?.status === "exhausted",
        10_000
      );

      expect(dead.releases[0]?.reason).toContain("MediaUnverified");
      expect(dead.releases[0]?.round).toBe(1);

      expect(
        (yield* api.upload("s10", "episodes/missing.mp3", "audio/mpeg", 4096))
          .status
      ).toBe(201);
      expect(
        (yield* api.command("Publish", "s10", "publish-s10-2", {
          releaseId: "r-2",
        })).status
      ).toBe(200);

      const blocked = yield* api.state("s10");
      expect(blocked.releases.map((r) => [r.generation, r.status])).toEqual([
        [1, "exhausted"],
        [2, "pending"],
      ]);
      expect(JSON.parse((yield* api.reconcile()).text)).toMatchObject({
        exhausted: ["s10/r-1"],
        started: [],
      });

      const abandoned = yield* cli([
        "abandon",
        ...remoteFor(api),
        "s10",
        "r-1",
      ]);

      expect(Exit.isSuccess(abandoned), String(abandoned)).toBe(true);

      const state = yield* waitFor(
        "S10 live 2",
        api.state("s10"),
        (s) => s.live === 2,
        20_000
      );

      expect(state.releases.map((r) => [r.generation, r.status])).toEqual([
        [1, "abandoned"],
        [2, "committed"],
      ]);
      expect(state.manifest?.episodes.map((e) => e.id).toSorted()).toEqual([
        "e1",
        "e2",
      ]);

      const feed = yield* liveFeed(api, "s10");
      expect([feed.status, feed.headers["x-ratcast-generation"]]).toEqual([
        200,
        "2",
      ]);

      const calls = yield* api.calls("s10");
      expect([calls["put-1"], calls["put-2"]]).toEqual([undefined, 1]);

      const again = yield* cli(["abandon", ...remoteFor(api), "s10", "r-2"]);
      expect(Exit.isFailure(again)).toBe(true);
      expect(String(again)).toContain("409");
    })
);

testcase(
  "S11 a feed object written by an older renderer is checked against its recorded digest, not re-rendered",
  (api) =>
    Effect.gen(function* s11() {
      for (const slug of ["s11", "s11c"]) {
        expect(yield* api.seed(slug, ["e1"])).toEqual([200, 201, 201, 200]);
      }

      expect(
        (yield* api.call("/__test/plant-feed/s11/older-renderer")).status
      ).toBe(200);
      expect((yield* api.call("/__test/plant-feed/s11c/corrupt")).status).toBe(
        200
      );

      for (const slug of ["s11", "s11c"]) {
        expect(
          (yield* api.command("Publish", slug, `publish-${slug}`, {
            releaseId: "r-1",
          })).status
        ).toBe(200);
      }

      yield* waitFor("S11 live", api.state("s11"), (s) => s.live === 1, 20_000);
      const feed = yield* liveFeed(api, "s11");
      expect([feed.status, feed.text]).toEqual([200, olderFeed]);
      expect((yield* api.calls("s11"))["put-1"]).toBeUndefined();

      const corrupt = yield* waitFor(
        "S11 corrupt exhausted at once",
        api.state("s11c"),
        (s) => s.releases[0]?.status === "exhausted",
        10_000
      );

      expect(corrupt.releases[0]?.reason).toContain("FeedMismatch");
      expect(corrupt.live).toBe(0);
      expect((yield* api.calls("s11c"))["head-1"]).toBe(1);
    })
);

const reconcileUntil = (
  label: string,
  api: Api,
  slug: string,
  done: (state: typeof PodcastState.Type) => boolean
) =>
  waitFor(
    label,
    reconcileOnce(api).pipe(Effect.andThen(api.state(slug))),
    done,
    30_000
  );

testcase(
  "S12 a saga run that dies in its commit or exhausted step is restarted by the reconciler with a fresh round",
  (api) =>
    Effect.gen(function* s12() {
      expect(yield* api.seed("s12", ["e1"])).toEqual([200, 201, 201, 200]);
      expect(
        (yield* api.command("Publish", "s12", "publish-s12", {
          releaseId: "fault-commit",
        })).status
      ).toBe(200);

      yield* waitFor(
        "S12 commit fault fired",
        api.probe("s12"),
        (probe) => probe?.commit === "fired",
        15_000
      );
      expect((yield* api.state("s12")).releases[0]?.status).toBe("pending");

      const committed = yield* reconcileUntil(
        "S12 live",
        api,
        "s12",
        (s) => s.live === 1
      );

      expect(committed.releases.map((r) => [r.status, r.round])).toEqual([
        ["committed", 2],
      ]);
      expect((yield* api.calls("s12"))["put-1"]).toBe(1);

      expect(yield* api.seed("s12x", ["e1"])).toEqual([200, 201, 201, 200]);
      expect((yield* api.fault("s12x", "fail-put", true)).status).toBe(200);
      expect(
        (yield* api.command("Publish", "s12x", "publish-s12x", {
          releaseId: "fault-exhaust",
        })).status
      ).toBe(200);

      yield* waitFor(
        "S12 exhausted fault fired",
        api.probe("s12x"),
        (probe) => probe?.exhausted === "fired",
        20_000
      );
      expect((yield* api.state("s12x")).releases[0]?.status).toBe("pending");

      const exhausted = yield* reconcileUntil(
        "S12 exhausted after restart",
        api,
        "s12x",
        (s) => s.releases[0]?.status === "exhausted"
      );

      expect(exhausted.releases[0]?.round).toBe(2);
      expect((yield* api.fault("s12x", "fail-put", false)).status).toBe(200);

      const redriven = yield* cli([
        "redrive",
        ...remoteFor(api),
        "s12x",
        "fault-exhaust",
      ]);

      expect(Exit.isSuccess(redriven), String(redriven)).toBe(true);

      const state = yield* waitFor(
        "S12 redriven live",
        api.state("s12x"),
        (s) => s.live === 1,
        20_000
      );

      expect(state.releases.map((r) => [r.status, r.round])).toEqual([
        ["committed", 3],
      ]);
    }),
  { fault: true }
);

testcase(
  "S13 one show that cannot be read does not stop the reconciler for the others",
  (api) =>
    Effect.gen(function* s13() {
      expect(yield* api.seed("s13", ["e1"])).toEqual([200, 201, 201, 200]);
      expect((yield* api.fault("s13", "fail-put", true)).status).toBe(200);
      expect(
        (yield* api.command("Publish", "s13", "publish-s13", {
          releaseId: "r-1",
        })).status
      ).toBe(200);
      yield* waitFor(
        "S13 exhausted",
        api.state("s13"),
        (s) => s.releases[0]?.status === "exhausted",
        30_000
      );

      expect(
        (yield* api.upload(brokenShow, "cover.png", "image/png", 512)).status
      ).toBe(201);

      const report = yield* api.reconcile();
      expect(report.status).toBe(200);
      expect(JSON.parse(report.text)).toMatchObject({
        shows: ["s13", brokenShow],
        exhausted: ["s13/r-1"],
        failed: [brokenShow],
      });
    })
);
