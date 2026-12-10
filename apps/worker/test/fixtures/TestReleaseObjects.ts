import { ObjectStoreUnavailable } from "@ratcast/domain/Publishing/PublishFailure";
import { ReleaseObjects } from "@ratcast/domain/Publishing/ReleaseObjects.external";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Random from "effect/Random";

import { PrivateObjects } from "../../src/PrivateBucket.ts";
import type { R2 } from "../../src/PrivateBucket.ts";
import { releaseObjectsWith } from "../../src/R2ReleaseObjects.ts";

export const callsPrefix = "__test/calls/";

export const faultPrefix = "__test/fault/";

export type FaultKind = "fail-put" | "hold";

export const holdLimit = 300;

export const markCall = (bucket: R2, slug: string, operation: string) =>
  Effect.gen(function* marking() {
    const at = yield* Clock.currentTimeMillis;
    const nonce = yield* Random.nextInt;

    yield* Effect.promise(() =>
      bucket.put(`${callsPrefix}${slug}/${operation}/${at}-${nonce}`, "")
    );
  });

export const faulted = (bucket: R2, slug: string, kind: FaultKind) =>
  Effect.promise(() => bucket.head(`${faultPrefix}${slug}/${kind}`)).pipe(
    Effect.map((object) => object !== null)
  );

const waitWhileHeld = (bucket: R2, slug: string) =>
  Effect.gen(function* holding() {
    for (let round = 0; round < holdLimit; round += 1) {
      if (!(yield* faulted(bucket, slug, "hold"))) {
        return;
      }

      yield* Effect.sleep("100 millis");
    }
  });

export const TestReleaseObjects = ReleaseObjects.toLayer(
  Effect.gen(function* testReleaseObjects() {
    const { bucket } = yield* PrivateObjects;
    const real = releaseObjectsWith(bucket);

    return {
      verifyMedia: real.verifyMedia,
      headFeed: (input) =>
        markCall(
          bucket,
          input.snapshot.slug,
          `head-${input.snapshot.generation}`
        ).pipe(Effect.andThen(real.headFeed(input))),
      putFeed: (input) =>
        Effect.gen(function* putFeed() {
          const { slug, generation } = input.snapshot;

          yield* markCall(bucket, slug, `put-${generation}`);
          yield* waitWhileHeld(bucket, slug);

          if (yield* faulted(bucket, slug, "fail-put")) {
            return yield* new ObjectStoreUnavailable({
              message: "test fault: every R2 put fails",
            });
          }

          return yield* real.putFeed(input);
        }),
    };
  })
);
