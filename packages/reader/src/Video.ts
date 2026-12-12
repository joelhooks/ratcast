import { WebLink } from "@ratcast/domain/Podcast/Values";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const timestamp = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 8_640_000_000_000_000 })
);

export const PlaybackId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9]{12,128}$/u)
);

const local = WebLink.check(
  Schema.makeFilter((href) => {
    const url = URL.parse(href);

    return url !== null && !url.search && !url.hash;
  })
);

export const VideoSource = Schema.TaggedUnion({
  Mux: { playbackId: PlaybackId, uploadedAt: timestamp },
  Hls: { playback: local, poster: local, uploadedAt: timestamp },
});

export const VideoBinding = Schema.Struct({
  id: Schema.NonEmptyString,
  guid: Schema.NonEmptyString,
  audio: Schema.NonEmptyString,
  duration: Schema.Finite.check(Schema.isGreaterThan(0)),
  source: VideoSource,
});

export const resolveVideo = (
  binding: Option.Option<typeof VideoBinding.Type>,
  episode: { readonly guid: string; readonly duration: number },
  audio: string,
  origin: string
) =>
  binding.pipe(
    Option.flatMap((video) => {
      if (
        video.guid !== episode.guid ||
        video.audio !== audio ||
        Math.abs(video.duration - episode.duration) > 1
      ) {
        return Option.none();
      }

      const frame = Math.min(12, Math.floor(video.duration / 2));

      return VideoSource.match(video.source, {
        Mux: ({ playbackId, uploadedAt }) =>
          Option.some({
            playback: `https://stream.mux.com/${playbackId}.m3u8`,
            poster: `https://image.mux.com/${playbackId}/thumbnail.jpg?time=${frame}&width=1280`,
            preview: `https://image.mux.com/${playbackId}/thumbnail.webp?time=${frame}&width=960`,
            uploadedAt,
          }),
        Hls: ({ playback, poster, uploadedAt }) =>
          URL.parse(playback)?.origin === origin &&
          URL.parse(poster)?.origin === origin
            ? Option.some({ playback, poster, uploadedAt })
            : Option.none(),
      });
    })
  );
