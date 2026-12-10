import * as Schema from "effect/Schema";

import {
  AppleCategory,
  AppleSubcategory,
  isSubcategoryOf,
} from "./AppleCategory.ts";
import { ShowSlug } from "./Podcast.id.ts";

const token = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,62}[A-Za-z0-9])?$/u;

export const ReleaseId = Schema.String.check(Schema.isPattern(token)).pipe(
  Schema.brand("Ratcast/ReleaseId")
);

export const EpisodeId = Schema.String.check(Schema.isPattern(token)).pipe(
  Schema.brand("Ratcast/EpisodeId")
);

export const MediaKey = Schema.String.check(
  Schema.isMaxLength(200),
  Schema.isPattern(
    /^[A-Za-z0-9](?:[A-Za-z0-9_-]|\.(?!\.))*(?:\/[A-Za-z0-9](?:[A-Za-z0-9_-]|\.(?!\.))*)*$/u
  )
).pipe(Schema.brand("Ratcast/MediaKey"));

export const AudioType = Schema.Literals([
  "audio/mpeg",
  "audio/mp4",
  "audio/x-m4a",
]);

export const ImageType = Schema.Literals(["image/png", "image/jpeg"]);

export const EpochMillis = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const TranscriptType = Schema.Literals([
  "application/x-subrip",
  "text/vtt",
]);

export const EpisodeNumber = Schema.Int.check(Schema.isGreaterThan(0));

export const Language = Schema.String.check(
  Schema.isPattern(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u)
);

const tab = 9;

const lineFeed = 10;

const carriageReturn = 13;

const isXmlChar = (point: number) =>
  point === tab ||
  point === lineFeed ||
  point === carriageReturn ||
  (point >= 0x20 && point <= 0xd7_ff) ||
  (point >= 0xe0_00 && point <= 0xff_fd) ||
  (point >= 0x1_00_00 && point <= 0x10_ff_ff);

export const xmlSafe = (value: string) => {
  for (const char of value) {
    if (!isXmlChar(char.codePointAt(0) ?? 0)) {
      return false;
    }
  }

  return true;
};

export const isXmlText = Schema.makeFilter(
  (value: string) =>
    xmlSafe(value) ||
    "Remove control characters; XML 1.0 allows only tab, line feed and carriage return below U+0020."
);

export const Text = (max: number) =>
  Schema.String.check(
    Schema.isTrimmed(),
    Schema.isNonEmpty(),
    Schema.isMaxLength(max),
    isXmlText
  );

export const PublicBase = Schema.String.check(
  Schema.isPattern(/^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$/u)
);

export const ShowSettings = Schema.Struct({
  title: Text(255),
  description: Text(4000),
  author: Text(255),
  ownerName: Text(255),
  ownerEmail: Schema.String.check(Schema.isPattern(/^[^\s@<>"]+@[^\s@<>"]+$/u)),
  language: Language,
  category: AppleCategory,
  subcategory: Schema.NullOr(AppleSubcategory),
  explicit: Schema.Boolean,
  type: Schema.Literals(["episodic", "serial"]),
  coverKey: MediaKey,
  coverType: ImageType,
  podcastGuid: Schema.String.check(Schema.isUUID()),
  publicBase: PublicBase,
}).check(
  Schema.makeFilter(
    (settings) =>
      settings.subcategory === null ||
      isSubcategoryOf(settings.category, settings.subcategory) ||
      `"${settings.subcategory}" is not an Apple subcategory of "${settings.category}".`
  )
);

export const WebLink = Text(2048).check(
  Schema.makeFilter((value) => {
    const url = URL.parse(value);

    return (
      (url !== null &&
        url.protocol === "https:" &&
        !url.username &&
        !url.password) ||
      "Expected an HTTPS URL without credentials."
    );
  })
);

export const Transcript = Schema.Struct({
  key: MediaKey,
  type: TranscriptType,
  language: Language,
});

export const Person = Schema.Struct({
  name: Text(255),
  role: Schema.Literals(["guest", "host"]),
  href: Schema.optional(WebLink),
  img: Schema.optional(WebLink),
});

const episodeFields = {
  id: EpisodeId,
  guid: Text(255),
  title: Text(255),
  notes: Text(4000),
  audioKey: MediaKey,
  chaptersKey: Schema.optional(Schema.NullOr(MediaKey)),
  episodeNumber: Schema.optional(EpisodeNumber),
  season: Schema.optional(EpisodeNumber),
  transcripts: Schema.optional(Schema.Array(Transcript)),
  persons: Schema.optional(Schema.Array(Person)),
  link: Schema.optional(WebLink),
  audioType: AudioType,
  length: Schema.Int.check(Schema.isGreaterThan(0)),
  duration: Schema.Int.check(Schema.isGreaterThan(0)),
  explicit: Schema.Boolean,
  type: Schema.Literals(["full", "trailer", "bonus"]),
};

export const Episode = Schema.Struct({
  ...episodeFields,
  publishedAt: Schema.optional(EpochMillis),
});

export const ReleasedEpisode = Schema.Struct({
  ...episodeFields,
  publishedAt: EpochMillis,
});

export const Snapshot = Schema.Struct({
  slug: ShowSlug,
  generation: Schema.Int,
  dueAt: EpochMillis,
  show: ShowSettings,
  episodes: Schema.Array(ReleasedEpisode),
});
