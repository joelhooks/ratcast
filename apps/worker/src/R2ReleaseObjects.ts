import type { ShowSlug } from "@ratcast/domain/Podcast/Podcast.id";
import type { Snapshot, MediaKey } from "@ratcast/domain/Podcast/Values";
import {
  FeedMismatch,
  MediaUnverified,
  ObjectStoreUnavailable,
} from "@ratcast/domain/Publishing/PublishFailure";
import { ReleaseObjects } from "@ratcast/domain/Publishing/ReleaseObjects.external";
import { renderFeed } from "@ratcast/feed/rss";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";

import {
  feedContentType,
  feedObjectKey,
  immutableCache,
  mediaObjectKey,
} from "./Keys.ts";
import { PrivateObjects } from "./PrivateBucket.ts";
import type { R2 } from "./PrivateBucket.ts";

const encoder = new TextEncoder();

export const feedRecord = (
  generation: number,
  digest: string,
  size: number
) => ({
  generation: String(generation),
  sha256: digest,
  size: String(size),
});

export const releaseObjectsWith = (bucket: R2) => {
  const call = <A>(
    operation: NonNullable<ObjectStoreUnavailable["operation"]>,
    run: (r2: R2) => Promise<A>
  ) =>
    Effect.tryPromise({
      try: () => run(bucket),
      catch: (cause) =>
        new ObjectStoreUnavailable({
          operation,
          message: `${operation}: ${String(cause)}`,
        }),
    });

  const sha256 = (bytes: Uint8Array<ArrayBuffer>) =>
    call("sha256", () => crypto.subtle.digest("SHA-256", bytes)).pipe(
      Effect.map((digest) => Hex.encode(new Uint8Array(digest)))
    );

  return {
    verifyMedia: Effect.fn("R2ReleaseObjects.verifyMedia")(
      function* verifyMedia({
        show,
        key,
        length,
        types,
      }: {
        readonly show: typeof ShowSlug.Type;
        readonly key: typeof MediaKey.Type;
        readonly length: number | null;
        readonly types: readonly string[];
      }) {
        const item = yield* call("head media", (r2) =>
          r2.head(mediaObjectKey(show, key))
        );

        if (item === null) {
          return yield* new MediaUnverified({ key, message: "not uploaded" });
        }

        const type = item.httpMetadata?.contentType ?? "";

        if (!types.includes(type)) {
          return yield* new MediaUnverified({
            key,
            message: `type ${type} is not ${types.join(" or ")}`,
          });
        }

        if (length !== null && item.size !== length) {
          return yield* new MediaUnverified({
            key,
            message: `size ${item.size} is not the declared ${length}`,
          });
        }

        return { size: item.size };
      }
    ),
    headFeed: Effect.fn("R2ReleaseObjects.headFeed")(function* headFeed({
      snapshot,
    }: {
      readonly snapshot: typeof Snapshot.Type;
    }) {
      const item = yield* call("read feed", (r2) =>
        r2.get(feedObjectKey(snapshot.slug, snapshot.generation))
      );

      if (item === null) {
        return { present: false };
      }

      const bytes = new Uint8Array(
        yield* call("read feed body", () => item.arrayBuffer())
      );

      const actual = feedRecord(
        snapshot.generation,
        yield* sha256(bytes),
        bytes.byteLength
      );

      const recorded = item.customMetadata ?? {};

      if (
        item.size !== bytes.byteLength ||
        recorded.generation !== actual.generation ||
        recorded.sha256 !== actual.sha256 ||
        recorded.size !== actual.size
      ) {
        return yield* new FeedMismatch({
          generation: snapshot.generation,
          message:
            "the immutable feed key holds bytes that do not match the digest recorded at its put",
        });
      }

      return { present: true };
    }),
    putFeed: Effect.fn("R2ReleaseObjects.putFeed")(function* putFeed({
      snapshot,
    }: {
      readonly snapshot: typeof Snapshot.Type;
    }) {
      const bytes = encoder.encode(renderFeed(snapshot));

      const record = feedRecord(
        snapshot.generation,
        yield* sha256(bytes),
        bytes.byteLength
      );

      const written = yield* call("put feed", (r2) =>
        r2.put(feedObjectKey(snapshot.slug, snapshot.generation), bytes, {
          onlyIf: { etagDoesNotMatch: "*" },
          httpMetadata: {
            contentType: feedContentType,
            cacheControl: immutableCache,
          },
          customMetadata: record,
        })
      );

      return { written: written !== null };
    }),
  };
};

export const R2ReleaseObjects = ReleaseObjects.toLayer(
  Effect.gen(function* r2ReleaseObjects() {
    const { bucket } = yield* PrivateObjects;

    return releaseObjectsWith(bucket);
  })
);
