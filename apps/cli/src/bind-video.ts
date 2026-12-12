import { Companion } from "@ratcast/reader/Library";
import type { VideoSource } from "@ratcast/reader/Video";
import { resolveVideo, VideoBinding } from "@ratcast/reader/Video";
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
      watch: Schema.optionalKey(Schema.Struct({ playback: Schema.String })),
    })
  ),
});

export const BindingProblem = Schema.TaggedUnion({
  MissingReader: {},
  UnknownEpisode: {},
  DifferentDuration: { recording: Schema.Finite, video: Schema.Finite },
  DifferentShow: { expected: Schema.String },
  StaleVideo: { id: Schema.String },
  Unavailable: {
    status: Schema.Literals([
      "WaitingForUpload",
      "Processing",
      "upload",
      "encoding",
      "no-video",
      "no-public-playback",
    ]),
  },
});

const {
  MissingReader,
  UnknownEpisode,
  DifferentDuration,
  DifferentShow,
  StaleVideo,
} = BindingProblem.cases;

export class VideoMismatch extends Schema.TaggedError<
  VideoMismatch,
  { readonly brand: unique symbol }
>()("VideoMismatch", {
  episode: Schema.String,
  reason: BindingProblem,
}) {
  override get message() {
    const detail = BindingProblem.match(this.reason, {
      MissingReader: () =>
        "Pass --reader with the current companion to preserve the published notes.",
      UnknownEpisode: () => "Check the episode ID in /index.json.",
      DifferentDuration: ({ recording, video }) =>
        `Video is ${video}s and audio is ${recording}s. Choose the same edit within one second.`,
      DifferentShow: ({ expected }) =>
        `Choose the companion for the published show ${expected}.`,
      StaleVideo: ({ id }) =>
        `The reader file does not match the live video for ${id}. Use the latest companion.`,
      Unavailable: ({ status }) =>
        `The video is unavailable (${status}). Check its status before binding.`,
    });

    return `Cannot attach video to ${this.episode}. ${detail}`;
  }
}

export const bindVideo = Effect.fn("Video.bind")(function* bindVideo(
  index: typeof PublishedIndex.Type,
  previous: Option.Option<typeof Companion.Type>,
  episode: string,
  ready: { readonly duration: number; readonly source: typeof VideoSource.Type }
) {
  if (index.show.hasReader && Option.isNone(previous)) {
    return yield* new VideoMismatch({
      episode,
      reason: MissingReader.make({}),
    });
  }

  const recording = Option.fromUndefinedOr(
    index.recordings.find((r) => r.id === episode)
  );

  if (Option.isNone(recording)) {
    return yield* new VideoMismatch({
      episode,
      reason: UnknownEpisode.make({}),
    });
  }

  const { audio, guid, duration } = recording.value;

  if (Math.abs(ready.duration - duration) > 1) {
    return yield* new VideoMismatch({
      episode,
      reason: DifferentDuration.make({
        recording: duration,
        video: ready.duration,
      }),
    });
  }

  const { slug, podcastGuid } = index.show;

  const reader = Option.getOrElse(previous, (): typeof Companion.Type => ({
    slug,
    podcastGuid,
    episodes: [],
  }));

  if (reader.slug !== slug || reader.podcastGuid !== podcastGuid) {
    return yield* new VideoMismatch({
      episode,
      reason: DifferentShow.make({ expected: slug }),
    });
  }

  const videos = reader.videos ?? [];

  for (const other of index.recordings) {
    if (other.watch === undefined || other.id === episode) {
      continue;
    }

    const existing = resolveVideo(
      Option.fromUndefinedOr(videos.find((v) => v.id === other.id)),
      other,
      other.audio,
      URL.parse(other.audio)?.origin ?? ""
    );

    if (
      Option.isNone(existing) ||
      existing.value.playback !== other.watch.playback
    ) {
      return yield* new VideoMismatch({
        episode,
        reason: StaleVideo.make({ id: other.id }),
      });
    }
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
