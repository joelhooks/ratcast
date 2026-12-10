import type * as Cloudflare from "@alchemy.run/cloudflare";
import { episodeKeys } from "@ratcast/domain/Podcast/EpisodeOwnership";
import { Podcast } from "@ratcast/domain/Podcast/Podcast.aggregate";
import { ShowSlug } from "@ratcast/domain/Podcast/Podcast.id";
import { MediaKey } from "@ratcast/domain/Podcast/Values";
import type { Snapshot } from "@ratcast/domain/Podcast/Values";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schema from "effect/Schema";

import {
  feedCache,
  feedContentType,
  feedObjectKey,
  mediaObjectKey,
} from "./Keys.ts";
import { mediaConditions } from "./MediaConditions.ts";
import { PrivateObjects } from "./PrivateBucket.ts";
import { ByteRange, byteRange, contentRange } from "./Range.ts";
import { readMp3Header, storedDuration } from "./stats/MediaMeasurement.ts";
import type { MediaAudio } from "./stats/Record.ts";

const isSlug = Schema.is(ShowSlug);

const isMediaKey = Schema.is(MediaKey);

interface R2Range {
  readonly offset: number;
  readonly length: number;
}

export class MissingFeed extends Schema.TaggedError<
  MissingFeed,
  { readonly brand: unique symbol }
>()("MissingFeed", { slug: Schema.String, generation: Schema.Int }) {}

export const notFound = HttpServerResponse.text("Not found.", { status: 404 });

export const released = (manifest: typeof Snapshot.Type | null, key: string) =>
  manifest !== null &&
  (manifest.show.coverKey === key ||
    manifest.episodes.some((episode) =>
      episodeKeys(episode).some((owned) => owned === key)
    ));

const headOnly = (status: number, headers: Headers) =>
  HttpServerResponse.empty({ status, headers });

const withBody = (
  object: Cloudflare.R2.ObjectBody,
  status: number,
  length: number,
  headers: Headers
) =>
  object.readable === undefined
    ? HttpServerResponse.stream(object.body, {
        status,
        contentLength: length,
        headers,
      })
    : HttpServerResponse.raw(object.readable, { status, headers });

export const PublicRoutes = Effect.gen(function* makePublicRoutes() {
  const { client } = yield* PrivateObjects;
  const podcasts = yield* Podcast;

  const feed = Effect.fn("Ratcast.feed")(function* feed(
    slug: string,
    head: boolean
  ) {
    if (!isSlug(slug)) {
      return notFound;
    }

    const { live } = yield* podcasts.get(slug);

    if (live === 0) {
      return notFound;
    }

    const key = feedObjectKey(slug, live);

    const headers = (size: number, etag: string) =>
      new Headers({
        "cache-control": feedCache,
        "content-length": String(size),
        "content-type": feedContentType,
        etag,
        "x-ratcast-generation": String(live),
      });

    if (head) {
      const meta = yield* client.head(key).pipe(Effect.orDie);

      return meta === null
        ? yield* Effect.die(new MissingFeed({ slug, generation: live }))
        : headOnly(200, headers(meta.size, meta.httpEtag));
    }

    const object = yield* client.get(key).pipe(Effect.orDie);

    return object === null
      ? yield* Effect.die(new MissingFeed({ slug, generation: live }))
      : withBody(
          object,
          200,
          object.size,
          headers(object.size, object.httpEtag)
        );
  });

  const media = Effect.fn("Ratcast.media")(function* media(
    slug: string,
    key: string,
    head: boolean,
    requestHeaders: Readonly<Record<string, string | undefined>>,
    seen: (slug: string, audio?: MediaAudio) => void
  ) {
    if (!isSlug(slug) || !isMediaKey(key)) {
      return notFound;
    }

    const { manifest } = yield* podcasts.get(slug);

    if (manifest !== null) {
      seen(slug);
    }

    if (!released(manifest, key)) {
      return notFound;
    }

    const episode = manifest?.episodes.find((entry) => entry.audioKey === key);

    const objectKey = mediaObjectKey(slug, key);
    const meta = yield* client.head(objectKey).pipe(Effect.orDie);

    if (meta === null) {
      return notFound;
    }

    const conditional = mediaConditions(
      requestHeaders,
      meta.httpEtag,
      meta.uploaded,
      head
    );

    const cache = {
      "cache-control": "public, no-cache",
      etag: meta.httpEtag,
      "last-modified": conditional.lastModified,
    };

    if (conditional.notModified) {
      return headOnly(304, new Headers(cache));
    }

    const range = byteRange(conditional.range, meta.size);

    const contentType =
      meta.httpMetadata?.contentType ?? "application/octet-stream";

    const duration = storedDuration(meta.customMetadata);

    const headers = (length: number | null) => {
      const result = new Headers({
        "accept-ranges": "bytes",
        ...cache,
        "content-type": contentType,
      });

      if (length !== null) {
        result.set("content-length", String(length));
      }

      if (!ByteRange.$is("Whole")(range)) {
        result.set("content-range", contentRange(range, meta.size));
      }

      return result;
    };

    const send = (status: number, length: number, part: R2Range | null) =>
      head
        ? Effect.succeed(headOnly(status, headers(length)))
        : client.get(objectKey, part === null ? {} : { range: part }).pipe(
            Effect.orDie,
            Effect.map((object) => {
              if (object === null) {
                return notFound;
              }

              if (
                episode !== undefined &&
                episode.duration > 0 &&
                duration !== null &&
                meta.size > 0
              ) {
                seen(slug, {
                  episode: episode.id,
                  file: meta.etag,
                  size: meta.size,
                  seconds: duration,
                  headerBytes:
                    contentType === "audio/mpeg" && duration >= 60
                      ? readMp3Header(client, objectKey, meta.etag).pipe(
                          Effect.orDie
                        )
                      : Effect.succeed(null),
                  offset: part?.offset ?? 0,
                });
              }

              return withBody(object, status, length, headers(length));
            })
          );

    return yield* ByteRange.$match(range, {
      Part: ({ offset, length }) => send(206, length, { offset, length }),
      Unsatisfiable: () => Effect.succeed(headOnly(416, headers(null))),
      Whole: () => send(200, meta.size, null),
    });
  });

  return { feed, media };
});
