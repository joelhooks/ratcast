import * as Schema from "effect/Schema";

const optionalText = Schema.optionalKey(Schema.String);

export const EntrySchema = Schema.Struct({
  title: Schema.String,
  url: Schema.String,
  text: optionalText,
  start: Schema.optionalKey(Schema.Finite),
  episodeId: optionalText,
});

export type Entry = typeof EntrySchema.Type;

export const SectionSchema = Schema.Struct({
  title: Schema.String,
  entries: Schema.Array(EntrySchema),
});

export type Section = typeof SectionSchema.Type;

export const RecordingSchema = Schema.Struct({
  guid: optionalText,
  id: Schema.String,
  title: Schema.String,
  publishedAt: Schema.Finite,
  duration: Schema.Finite,
  audio: Schema.String,
  video: optionalText,
  watch: Schema.optionalKey(
    Schema.Struct({
      playback: Schema.String,
      poster: Schema.String,
      preview: optionalText,
      uploadedAt: Schema.Finite,
      captions: optionalText,
    })
  ),
  thumbnail: optionalText,
  transcripts: Schema.Array(EntrySchema),
  chapters: optionalText,
});

export type Recording = typeof RecordingSchema.Type;

export const PageSchema = Schema.Struct({
  path: Schema.String,
  url: Schema.String,
  title: Schema.String,
  description: Schema.String,
  kind: Schema.Literals([
    "show",
    "episode",
    "transcript",
    "guest",
    "interest",
    "reference",
    "index",
    "search",
  ]),
  sections: Schema.Array(SectionSchema),
  recordings: Schema.Array(RecordingSchema),
});

export type Page = typeof PageSchema.Type;

export interface Library {
  readonly slug?: string;
  readonly podcastGuid?: string;
  readonly generation: number;
  readonly origin: string;
  readonly title: string;
  readonly author: string;
  readonly language: string;
  readonly rss: string;
  readonly cover: string;
  readonly subject?: string;
  readonly thumbnail?: string;
  readonly pages: readonly Page[];
}
