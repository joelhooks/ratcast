import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";

import { measureMp3 } from "./AudioHeader.ts";

type Bucket = Cloudflare.R2.ReadWriteBucketClient;

const measurementKey = (key: string, etag: string) =>
  `stats/measurement/${key}/${etag}.txt`;

export const recordMp3Header = (
  bucket: Bucket,
  key: string,
  etag: string,
  size: number
) =>
  Effect.gen(function* measureStoredMp3() {
    const header = yield* measureMp3(size, (offset, length) =>
      Effect.gen(function* readSlice() {
        const slice = yield* bucket.get(key, { range: { offset, length } });

        return slice === null
          ? new Uint8Array()
          : new Uint8Array(yield* slice.arrayBuffer());
      })
    );

    if (header !== null) {
      yield* bucket.put(measurementKey(key, etag), String(header));
    }
  });

export const readMp3Header = (bucket: Bucket, key: string, etag: string) =>
  Effect.gen(function* readStoredMp3Measurement() {
    const object = yield* bucket.get(measurementKey(key, etag));

    if (object === null) {
      return null;
    }

    const text = yield* object.text();

    return /^\d+$/u.test(text) ? Number(text) : null;
  });

export const storedDuration = (
  metadata: Readonly<Record<string, string>> | undefined
) => {
  const duration = Number(metadata?.duration);

  return Number.isFinite(duration) && duration > 0 ? duration : null;
};
