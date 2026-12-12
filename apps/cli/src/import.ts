import { isDeepStrictEqual } from "node:util";

import { importBlock } from "@ratcast/domain/Podcast/ImportPolicy";
import { FirstRelease } from "@ratcast/domain/Podcast/PodcastState";
import { Episode, EpisodeId } from "@ratcast/domain/Podcast/Values";
import * as Console from "effect/Console";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { adminRead, putMediaBytes, readShow, sendCommand } from "./client.ts";
import type { Target } from "./client.ts";

const maxBytes = 100 * 1024 * 1024 - 1;

const positive = Schema.Int.check(Schema.isGreaterThan(0));

const hash = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));

const slug = Schema.String.check(
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u)
);

const showSlug = Schema.String.check(
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u)
);

const fileName = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)+$/u)
);

const isXmlSafe = (value: string) => {
  for (const char of value) {
    const point = char.codePointAt(0) ?? 0;

    if (!(
      point === 9 ||
      point === 10 ||
      point === 13 ||
      (point >= 32 && point < 0xd8_00) ||
      (point >= 0xe0_00 && point <= 0xff_fd) ||
      point >= 0x1_00_00
    )) {
      return false;
    }
  }

  return true;
};

const text = (limit: number) =>
  Schema.String.check(
    Schema.isTrimmed(),
    Schema.isNonEmpty(),
    Schema.isMaxLength(limit),
    Schema.makeFilter(isXmlSafe)
  );

const link = text(2048).check(
  Schema.makeFilter((value) => {
    const url = URL.parse(value);

    return (
      url !== null &&
      url.protocol === "https:" &&
      !url.username &&
      !url.password
    );
  })
);

const person = Schema.Struct({
  name: text(255),
  href: Schema.optional(link),
  img: Schema.optional(link),
});

const Bundle = Schema.fromJsonString(
  Schema.Struct({
    schema: Schema.Literal("podcast-desk.ratcast-bundle.v2"),
    slug,
    title: text(255),
    notes: text(4000),
    explicit: Schema.optional(Schema.Boolean),
    episode: positive,
    season: Schema.optional(positive),
    guest: person,
    host: person,
    published: Schema.DateTimeUtcFromString,
    youtube_url: link,
    duration_seconds: Schema.Number.check(
      Schema.isFinite(),
      Schema.isGreaterThan(0)
    ),
    audio: Schema.Struct({ file: fileName, bytes: positive, sha256: hash }),
    files: Schema.Struct({
      audio: fileName,
      chapters: fileName,
      srt: fileName,
      vtt: fileName,
    }),
  })
);

export class ImportRefused extends Schema.TaggedError<
  ImportRefused,
  { readonly brand: unique symbol }
>()("ImportRefused", {
  reason: Schema.Literals([
    "media-size",
    "bundle-path",
    "audio-name",
    "audio-integrity",
    "episode-time",
    "duplicate-episode",
    "immutable-episode",
    "media-integrity",
    "show-slug",
    "reader-size",
    "reader-encoding",
    "reader-schema",
    "reader-show",
    "backup",
  ]),
  message: Schema.String,
}) {}

export const bytesHash = Effect.fn("Ratcast.bytesHash")(function* bytesHash(
  bytes: Uint8Array
) {
  const digest = yield* Digest.Digest;

  return yield* digest.digestHex(Digest.sha256, bytes);
});

export const readUpload = Effect.fn("Ratcast.readUpload")(function* readUpload(
  file: string
) {
  const fs = yield* FileSystem.FileSystem;
  const stat = yield* fs.stat(file);

  if (stat.type !== "File" || stat.size <= 0n || stat.size > BigInt(maxBytes)) {
    return yield* new ImportRefused({
      reason: "media-size",
      message: `${file}: expected a non-empty file under 100 MB; larger files need multipart upload.`,
    });
  }

  return yield* fs.readFile(file);
});

const describe = Effect.fn("Ratcast.describeBundleMedia")(function* describe(
  dir: string,
  name: string,
  type: string
) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const file = path.join(dir, name);

  if (yield* Effect.map(fs.realPath(file), (resolved) => resolved !== file)) {
    return yield* new ImportRefused({
      reason: "bundle-path",
      message: `${name}: bundle media must be a regular file inside the bundle.`,
    });
  }

  const bytes = yield* readUpload(file);

  return {
    file,
    type,
    hash: yield* bytesHash(bytes),
    length: bytes.byteLength,
  };
});

const readBundle = Effect.fn("Ratcast.readBundle")(function* readBundle(
  input: string,
  show: string,
  titleWithGuest: boolean
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.realPath(input);
  const metadata = yield* fs.readFileString(path.join(dir, "metadata.json"));
  const bundle = yield* Schema.decodeUnknownEffect(Bundle)(metadata);

  if (bundle.audio.file !== bundle.files.audio) {
    return yield* new ImportRefused({
      reason: "audio-name",
      message: `${input}: audio file names disagree in metadata.json.`,
    });
  }

  const audio = yield* describe(dir, bundle.files.audio, "audio/mpeg");

  if (
    audio.hash !== bundle.audio.sha256 ||
    audio.length !== bundle.audio.bytes
  ) {
    return yield* new ImportRefused({
      reason: "audio-integrity",
      message: `${input}: audio SHA-256 or byte length does not match metadata.json.`,
    });
  }

  const chapters = yield* describe(
    dir,
    bundle.files.chapters,
    "application/json+chapters"
  );

  const srt = yield* describe(dir, bundle.files.srt, "application/x-subrip");
  const vtt = yield* describe(dir, bundle.files.vtt, "text/vtt");

  const object = <T extends typeof audio>(media: T, extension: string) => ({
    ...media,
    key: `${bundle.slug}/${media.hash}.${extension}`,
  });

  const enclosure = object(audio, "mp3");
  const chapterFile = object(chapters, "json");
  const subRip = object(srt, "srt");
  const webVtt = object(vtt, "vtt");
  const duration = Math.ceil(bundle.duration_seconds);
  const publishedAt = DateTime.toEpochMillis(bundle.published);

  const title =
    titleWithGuest &&
    !bundle.title.toLowerCase().includes(bundle.guest.name.toLowerCase())
      ? `${bundle.title} with ${bundle.guest.name}`
      : bundle.title;

  yield* Schema.decodeUnknownEffect(text(255))(title);

  if (publishedAt < 0 || !Number.isSafeInteger(duration)) {
    return yield* new ImportRefused({
      reason: "episode-time",
      message: `${input}: publication time or duration is out of range.`,
    });
  }

  const episode = {
    id: bundle.slug,
    guid: `${show}:${bundle.slug}`,
    title,
    notes: bundle.notes,
    audioKey: enclosure.key,
    audioType: "audio/mpeg",
    chaptersKey: chapterFile.key,
    transcripts: [
      { key: subRip.key, type: subRip.type },
      { key: webVtt.key, type: webVtt.type },
    ],
    persons: [
      { ...bundle.guest, role: "guest" },
      { ...bundle.host, role: "host" },
    ],
    episodeNumber: bundle.episode,

    publishedAt,
    link: bundle.youtube_url,
    length: audio.length,
    duration,
    explicit: bundle.explicit,
    type: "full",
  };

  return {
    media: [
      { ...enclosure, duration },
      { ...chapterFile, duration: null },
      { ...subRip, duration: null },
      { ...webVtt, duration: null },
    ],
    episode:
      bundle.season === undefined
        ? episode
        : { ...episode, season: bundle.season },
  };
});

const Drafts = Schema.Struct({
  settings: Schema.Struct({
    language: Schema.String,
    explicit: Schema.Boolean,
  }),
  episodes: Schema.Array(Episode),
  withdrawn: Schema.optional(Schema.Array(EpisodeId)),
  firstReleased: Schema.Array(FirstRelease),
});

const planImport = Effect.fn("Ratcast.planImport")(function* planImport(
  state: typeof Drafts.Type,
  validated: readonly Effect.Success<ReturnType<typeof readBundle>>[],
  overwriteCorrections: boolean
) {
  const { episodes, settings } = state;

  const explicitByEpisode = new Map<string, boolean>(
    episodes.map(({ id, explicit }) => [id, explicit])
  );

  const bundles = validated.map(({ episode, media }) => ({
    media,
    episode: {
      ...episode,
      explicit:
        episode.explicit ??
        explicitByEpisode.get(episode.id) ??
        settings.explicit,
      transcripts: episode.transcripts.map((transcript) => ({
        ...transcript,
        language: settings.language,
      })),
    },
  }));

  const pending: typeof bundles = [];

  for (const bundle of bundles) {
    const episode = yield* Schema.decodeUnknownEffect(Episode)(bundle.episode);

    const blocked = importBlock(state, episode, overwriteCorrections);

    if (blocked === "withdrawn") {
      yield* Console.log(`Skipped ${episode.id}: withdrawn.`);
    } else if (blocked === "published-correction") {
      yield* Console.log(
        `Skipped ${episode.id}: bundle differs from the published episode's working title, notes or explicit rating. Use --overwrite-corrections to replace them.`
      );
    } else if (
      !isDeepStrictEqual(
        episodes.find(({ id }) => id === episode.id),
        episode
      )
    ) {
      pending.push(bundle);
    }
  }

  return pending;
});

export const importBundles = Effect.fn("Ratcast.importBundles")(
  function* importBundles(
    input: Target & {
      readonly show: string;
      readonly bundles: readonly string[];
      readonly titleWithGuest: boolean;
      readonly overwriteCorrections: boolean;
      readonly yes: boolean;
    }
  ) {
    const show = yield* Schema.decodeEffect(showSlug)(input.show);
    const validated: Effect.Success<ReturnType<typeof readBundle>>[] = [];

    for (const dir of input.bundles) {
      validated.push(yield* readBundle(dir, show, input.titleWithGuest));
    }

    const ids = new Set(validated.map(({ episode }) => episode.id));

    if (ids.size !== validated.length) {
      return yield* new ImportRefused({
        reason: "duplicate-episode",
        message: "Each bundle must have a different episode slug.",
      });
    }

    const state = yield* Schema.decodeUnknownEffect(Drafts)(
      yield* readShow(input, show)
    );

    const { episodes } = state;

    const pending = yield* planImport(
      state,
      validated,
      input.overwriteCorrections
    );

    for (const { episode } of pending) {
      const old = episodes.find(({ id }) => id === episode.id);

      if (
        old &&
        (old.guid !== episode.guid ||
          old.audioKey !== episode.audioKey ||
          old.audioType !== episode.audioType ||
          old.length !== episode.length)
      ) {
        return yield* new ImportRefused({
          reason: "immutable-episode",
          message: `${episode.id}: import cannot replace the episode's GUID or audio.`,
        });
      }
    }

    if (pending.length === 0) {
      return yield* Console.log("Import plan: no changes.");
    }

    yield* Console.log(
      `Import plan for ${show}:\n${pending.map(({ episode }) => `  ${episode.id}: ${episode.title} (draft)`).join("\n")}`
    );

    if (!input.yes) {
      return yield* Console.log(
        "No writes made. Pass --yes to import these drafts."
      );
    }

    for (const { episode, media } of pending) {
      for (const file of media) {
        const existing = yield* adminRead(
          input,
          `/admin/media/${show}/${file.key}`
        );

        if (existing.status === 200) {
          const bytes = new Uint8Array(yield* existing.arrayBuffer);

          if (
            (yield* bytesHash(bytes)) === file.hash &&
            existing.headers["content-type"] === file.type
          ) {
            continue;
          }
        } else if (existing.status === 404) {
          const bytes = yield* readUpload(file.file);

          if ((yield* bytesHash(bytes)) === file.hash) {
            yield* putMediaBytes(
              input,
              show,
              file.key,
              bytes,
              file.type,
              file.duration
            );
            continue;
          }
        }

        return yield* new ImportRefused({
          reason: "media-integrity",
          message: `${file.key}: immutable media verification failed (HTTP ${existing.status}).`,
        });
      }

      const payload = yield* Schema.decodeUnknownEffect(Schema.Json)({
        episode,
        importPolicy: input.overwriteCorrections
          ? "overwrite-corrections"
          : "protect-corrections",
      });

      yield* sendCommand(input, "PutEpisode", show, payload, {
        payload,
        previous: yield* Schema.decodeUnknownEffect(Schema.Json)(
          episodes.find(({ id }) => id === episode.id) ?? null
        ),
      });
    }

    return yield* Console.log(
      `Imported ${pending.length} draft(s). Nothing published.`
    );
  }
);
