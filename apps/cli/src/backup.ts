import { MediaKey as keySchema } from "@ratcast/domain/Podcast/Values";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { adminRead, putMediaBytes, readShow } from "./client.ts";
import type { Target } from "./client.ts";
import { trimBase } from "./guid.ts";
import { bytesHash, ImportRefused, readUpload } from "./import.ts";

const slugSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u)
);

const sha = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));

const positive = Schema.Int.check(Schema.isGreaterThan(0));

const media = Schema.Struct({
  key: keySchema,
  type: Schema.String,
  duration: Schema.NullOr(positive),
  sha256: sha,
  size: positive,
});

const feed = Schema.Struct({
  generation: positive,
  sha256: sha,
  size: positive,
});

const Backup = Schema.fromJsonString(
  Schema.Struct({
    schema: Schema.Literal("ratcast.backup.v1"),
    slug: slugSchema,
    state: Schema.Json,
    media: Schema.Array(media),
    feeds: Schema.Array(feed),
  })
);

const Show = Schema.Struct({ coverKey: keySchema });

const Episode = Schema.Struct({
  audioKey: keySchema,
  chaptersKey: Schema.optional(Schema.NullOr(keySchema)),
  transcripts: Schema.optional(Schema.Array(Schema.Struct({ key: keySchema }))),
});

const Snapshot = Schema.Struct({ show: Show, episodes: Schema.Array(Episode) });

const Row = Schema.Struct({ snapshot: Schema.NullOr(Snapshot) });

const Ledger = Schema.Struct({
  settings: Show,
  manifest: Schema.NullOr(Snapshot),
  episodes: Schema.Array(Episode),
  releases: Schema.Array(
    Schema.Struct({
      ...Row.fields,
      generation: positive,
      status: Schema.String,
    })
  ),
  preparations: Schema.optional(Schema.Array(Row)),
  schedules: Schema.Array(Schema.Struct({ outcome: Schema.String })),
});

const fail = (message: string) =>
  new ImportRefused({ reason: "backup", message });

const feedRoute = (slug: string, generation: number) =>
  `/admin/backup/${slug}/feeds/${generation}`;

const mediaRoute = (slug: string, key: string) => `/admin/media/${slug}/${key}`;

const inventory = Effect.fn("Ratcast.backupInventory")(function* inventory(
  state: typeof Schema.Json.Type
) {
  const ledger = yield* Schema.decodeUnknownEffect(Ledger)(state);

  if (
    ledger.releases.some(({ status }) => status === "pending") ||
    ledger.schedules.some(({ outcome }) => outcome === "waiting")
  ) {
    return yield* fail(
      "Wait for pending publishes and resolve waiting schedules before backup or restore."
    );
  }

  const snapshots = [
    ledger.manifest,
    ...ledger.releases.map(({ snapshot }) => snapshot),
    ...(ledger.preparations ?? []).map(({ snapshot }) => snapshot),
  ].filter((snapshot) => snapshot !== null);

  const episodes = [
    ...ledger.episodes,
    ...snapshots.flatMap(({ episodes: rows }) => rows),
  ];

  return {
    keys: [
      ...new Set([
        ledger.settings.coverKey,
        ...snapshots.map(({ show }) => show.coverKey),
        ...episodes.flatMap(({ audioKey, chaptersKey, transcripts }) => [
          audioKey,
          ...(chaptersKey === null || chaptersKey === undefined
            ? []
            : [chaptersKey]),
          ...(transcripts ?? []).map(({ key }) => key),
        ]),
      ]),
    ].toSorted(),
    generations: ledger.releases
      .filter(({ status }) => status === "committed")
      .map(({ generation }) => generation)
      .toSorted((left, right) => left - right),
  };
});

const readBytes = Effect.fn("Ratcast.backupRead")(function* readBytes(
  target: Target,
  route: string
) {
  const response = yield* adminRead(target, route);

  if (response.status !== 200) {
    return yield* fail(`Cannot read ${route}: HTTP ${response.status}.`);
  }

  const duration = Number(response.headers["x-ratcast-duration"]);

  return {
    bytes: new Uint8Array(yield* response.arrayBuffer),
    type: response.headers["content-type"] ?? "",
    duration: Number.isSafeInteger(duration) && duration > 0 ? duration : null,
  };
});

export const backupShow = Effect.fn("Ratcast.backupShow")(function* backupShow(
  target: Target & { readonly slug: string; readonly dir: string }
) {
  const slug = yield* Schema.decodeEffect(slugSchema)(target.slug);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const state = yield* readShow(target, slug);
  const { keys, generations } = yield* inventory(state);
  const catalog = yield* adminRead(target, `/admin/backup/${slug}/media`);

  if (catalog.status !== 200) {
    return yield* fail(`Cannot list backup media: HTTP ${catalog.status}.`);
  }

  const allKeys = yield* Schema.decodeEffect(
    Schema.fromJsonString(Schema.Array(keySchema))
  )(yield* catalog.text);

  const mediaKeys = new Set(allKeys);

  if (!keys.every((key) => mediaKeys.has(key))) {
    return yield* fail(
      "Show ledger references media that is missing from the bucket."
    );
  }

  yield* fs.makeDirectory(target.dir, { mode: 0o700 });

  const writeBlob = Effect.fn("Ratcast.writeBackupBlob")(function* writeBlob(
    bytes: Uint8Array
  ) {
    const digest = yield* bytesHash(bytes);
    yield* fs.writeFile(path.join(target.dir, digest), bytes, { mode: 0o600 });

    return { size: bytes.byteLength, sha256: digest };
  });

  const objects: (typeof media.Type)[] = [];

  for (const key of allKeys) {
    const { bytes, type, duration } = yield* readBytes(
      target,
      mediaRoute(slug, key)
    );

    objects.push({ key, type, duration, ...(yield* writeBlob(bytes)) });
  }

  const feeds: (typeof feed.Type)[] = [];

  for (const generation of generations) {
    const { bytes } = yield* readBytes(target, feedRoute(slug, generation));
    feeds.push({ generation, ...(yield* writeBlob(bytes)) });
  }

  const manifest = yield* Schema.encodeEffect(Backup)({
    schema: "ratcast.backup.v1",
    slug,
    state,
    media: objects,
    feeds,
  });

  yield* fs.writeFileString(path.join(target.dir, "backup.json"), manifest, {
    mode: 0o600,
  });

  return yield* Console.log(
    `Backed up ${slug}: ${objects.length} media files, ${feeds.length} feed generations.`
  );
});

const write = Effect.fn("Ratcast.restoreWrite")(function* write(
  request: HttpClientRequest.HttpClientRequest,
  target: Target
) {
  const client = yield* HttpClient.HttpClient;

  const response = yield* client.execute(
    request.pipe(HttpClientRequest.bearerToken(target.token))
  );

  if (response.status !== 204) {
    return yield* fail(
      `Restore request failed (${response.status}): ${yield* response.text}`
    );
  }

  return yield* Effect.void;
});

export const restoreShow = Effect.fn("Ratcast.restoreShow")(
  function* restoreShow(target: Target & { readonly dir: string }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const archive = yield* Schema.decodeEffect(Backup)(
      yield* fs.readFileString(path.join(target.dir, "backup.json"))
    );

    const { slug, state, media: objects, feeds } = archive;
    const { keys, generations } = yield* inventory(state);
    const mediaKeys = new Set(objects.map(({ key }) => key));

    if (
      mediaKeys.size !== objects.length ||
      !keys.every((key) => mediaKeys.has(key)) ||
      JSON.stringify(generations) !==
        JSON.stringify(
          feeds
            .map(({ generation }) => generation)
            .toSorted((left, right) => left - right)
        )
    ) {
      return yield* fail("Backup inventory does not match its show ledger.");
    }

    const readBlob = Effect.fn("Ratcast.readBackupBlob")(
      function* readBlob(record: {
        readonly sha256: string;
        readonly size: number;
      }) {
        const bytes = yield* readUpload(path.join(target.dir, record.sha256));

        if (
          bytes.byteLength !== record.size ||
          (yield* bytesHash(bytes)) !== record.sha256
        ) {
          return yield* fail(
            `Backup blob ${record.sha256} did not match the manifest.`
          );
        }

        return bytes;
      }
    );

    for (const record of [...objects, ...feeds]) {
      yield* readBlob(record);
    }

    const targetStatus = yield* adminRead(target, `/admin/show-state/${slug}`);

    if (targetStatus.status !== 404) {
      return yield* fail(
        `Restore requires an empty destination show; readback returned ${targetStatus.status}.`
      );
    }

    for (const object of objects) {
      const existing = yield* adminRead(target, mediaRoute(slug, object.key));

      if (existing.status === 200) {
        if (
          (yield* bytesHash(new Uint8Array(yield* existing.arrayBuffer))) !==
            object.sha256 ||
          existing.headers["content-type"] !== object.type
        ) {
          return yield* fail(
            `Destination media ${object.key} differs from the backup.`
          );
        }
      } else if (existing.status === 404) {
        yield* putMediaBytes(
          target,
          slug,
          object.key,
          yield* readBlob(object),
          object.type,
          object.duration
        );
      } else {
        return yield* fail(
          `Cannot check destination media ${object.key}: HTTP ${existing.status}.`
        );
      }
    }

    const base = trimBase(target.url);

    for (const record of feeds) {
      yield* write(
        HttpClientRequest.put(
          `${base}${feedRoute(slug, record.generation)}`
        ).pipe(
          HttpClientRequest.bodyUint8Array(
            yield* readBlob(record),
            "application/rss+xml"
          )
        ),
        target
      );
    }

    yield* write(
      HttpClientRequest.post(`${base}/admin/restore/${slug}`).pipe(
        HttpClientRequest.bodyJsonUnsafe({ state })
      ),
      target
    );

    return yield* Console.log(
      `Restored ${slug}. Its feed retains the original public URLs.`
    );
  }
);
