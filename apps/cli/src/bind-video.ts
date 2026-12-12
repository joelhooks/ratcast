import { Companion } from "@ratcast/reader/Library";
import type { VideoSource } from "@ratcast/reader/Video";
import { VideoBinding } from "@ratcast/reader/Video";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const PublishedIndex = Schema.Struct({
  show: Schema.Struct({
    slug: Schema.NonEmptyString,
    hasReader: Schema.Boolean,
    podcastGuid: Schema.NonEmptyString,
  }),
  recordings: Schema.Array(
    Schema.Struct({
      id: VideoBinding.fields.id,
      guid: VideoBinding.fields.guid,
      audio: VideoBinding.fields.audio,
      duration: VideoBinding.fields.duration,
      watch: Schema.optionalKey(Schema.Unknown),
    })
  ),
});

export class VideoMismatch extends Schema.TaggedError<
  VideoMismatch,
  { readonly brand: unique symbol }
>()("VideoMismatch", {
  episode: Schema.String,
  reason: Schema.Literals([
    "unknown episode",
    "different show",
    "different duration",
    "missing previous videos",
    "missing reader file",
    "video unavailable",
  ]),
}) {
  override get message() {
    return `Cannot attach video to ${this.episode} (${this.reason}). Check the live recording and current reader file.`;
  }
}

export const bindVideo = Effect.fn("Video.bind")(function* bindVideo(
  index: typeof PublishedIndex.Type,
  previous: Option.Option<typeof Companion.Type>,
  episode: string,
  ready: { readonly duration: number; readonly source: typeof VideoSource.Type }
) {
  if (index.show.hasReader && Option.isNone(previous)) {
    return yield* new VideoMismatch({ episode, reason: "missing reader file" });
  }

  const recording = Option.fromUndefinedOr(
    index.recordings.find((r) => r.id === episode)
  );

  if (Option.isNone(recording)) {
    return yield* new VideoMismatch({ episode, reason: "unknown episode" });
  }

  const { audio, guid, duration } = recording.value;

  if (Math.abs(ready.duration - duration) > 1) {
    return yield* new VideoMismatch({ episode, reason: "different duration" });
  }

  const { slug, podcastGuid } = index.show;

  const reader = Option.getOrElse(previous, (): typeof Companion.Type => ({
    slug,
    podcastGuid,
    episodes: [],
  }));

  if (reader.slug !== slug || reader.podcastGuid !== podcastGuid) {
    return yield* new VideoMismatch({ episode, reason: "different show" });
  }

  const videos = reader.videos ?? [];

  if (
    index.recordings.some(
      (r) =>
        r.watch !== undefined &&
        r.id !== episode &&
        !videos.some((v) => v.id === r.id)
    )
  ) {
    return yield* new VideoMismatch({
      episode,
      reason: "missing previous videos",
    });
  }

  const binding = yield* VideoBinding.makeEffect({
    id: episode,
    guid,
    audio,
    duration: ready.duration,
    source: ready.source,
  });

  return yield* Companion.makeEffect({
    ...reader,
    videos: [...videos.filter((v) => v.id !== episode), binding],
  });
});
