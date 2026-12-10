import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { PrivateObjects, PrivateObjectsLive } from "../PrivateBucket.ts";
import { day, RawHitSchema } from "./Counting.ts";
import type { RawHit } from "./Counting.ts";
import { rawHour, retentionDays, rollup } from "./Rollup.ts";

const batchKey = "batch";

const flushAfter = 30_000;

const batchSize = 64;

const Batch = Schema.Struct({
  key: Schema.String,
  hits: Schema.Array(RawHitSchema),
  sealed: Schema.Boolean,
});

const decodeBatch = Schema.decodeUnknownEffect(Batch);

const decodeHit = Schema.decodeUnknownEffect(RawHitSchema);

const rollupName = "rollup";

export class StatsBuffer extends Cloudflare.DurableObject<StatsBuffer>()(
  "StatsBuffer",
  Effect.gen(function* bindStats() {
    const { client } = yield* PrivateObjects;
    const { storage } = yield* Cloudflare.DurableObjectState;
    // @effect-diagnostics-next-line unstableApiUsage:off -- Effect 4.2.0 is pinned; this nonce only names an immutable R2 batch.
    const random = yield* SecureRandom.SecureRandom;

    // @effect-diagnostics-next-line returnEffectInGen:off -- Alchemy separates binding initialization from per-instance setup.
    return Effect.gen(function* makeStats() {
      const gate = yield* Semaphore.make(1);

      const load = storage
        .get(batchKey)
        .pipe(
          Effect.flatMap((value) =>
            value === undefined ? Effect.succeed(null) : decodeBatch(value)
          )
        );

      const flushBatch = Effect.fnUntraced(function* flushBatch(
        batch: typeof Batch.Type
      ) {
        const [first] = batch.hits;
        const now = yield* Clock.currentTimeMillis;

        if (first !== undefined && now - first.at < retentionDays * day) {
          if (!batch.sealed) {
            yield* storage.put(batchKey, { ...batch, sealed: true });
          }

          yield* client.put(
            batch.key,
            `${batch.hits.map((hit) => JSON.stringify(hit)).join("\n")}\n`
          );
        }

        yield* storage.delete(batchKey);
      });

      const flush = gate.withPermit(
        Effect.gen(function* flush() {
          const batch = yield* load;

          if (batch !== null) {
            yield* flushBatch(batch);
          }
        })
      );

      return {
        append: (incoming: RawHit) =>
          gate
            .withPermit(
              Effect.gen(function* append() {
                const record = yield* decodeHit(incoming);
                let batch = yield* load;

                if (batch?.sealed === true) {
                  yield* flushBatch(batch);
                  batch = null;
                }

                const next = {
                  key:
                    batch?.key ??
                    `${rawHour(record.at)}${record.slug}/${yield* random.uuidV4()}.ndjson`,
                  hits: [...(batch?.hits ?? []), record],
                  sealed: false,
                };

                const now = yield* Clock.currentTimeMillis;
                yield* storage.transaction((txn) =>
                  Effect.gen(function* commitBatch() {
                    if (batch === null) {
                      yield* txn.setAlarm(now + flushAfter);
                    }

                    yield* txn.put(batchKey, next);
                  })
                );

                if (next.hits.length >= batchSize) {
                  yield* flushBatch(next);
                }
              })
            )
            .pipe(Effect.orDie),
        alarm: () =>
          flush.pipe(
            Effect.catchCause(() =>
              Effect.logWarning("ratcast stats buffer flush failed").pipe(
                Effect.andThen(Clock.currentTimeMillis),
                Effect.flatMap((now) => storage.setAlarm(now + flushAfter))
              )
            )
          ),
        flush: () => flush.pipe(Effect.orDie),
        rollup: (now: number) =>
          gate.withPermit(rollup(client, now)).pipe(Effect.orDie),
      };
    });
  }).pipe(
    // @effect-diagnostics-next-line unstableApiUsage:off -- Supplies the same pinned WebCrypto-backed nonce generator.
    Effect.provide([PrivateObjectsLive, SecureRandom.layerWebCrypto])
  )
) {}

const makeStats = Effect.gen(function* makeStats() {
  const namespace = yield* StatsBuffer;

  const buffer = (slug: string, at: number) =>
    namespace.getByName(`${rawHour(at)}${slug}`);

  return {
    append: (hit: RawHit) => buffer(hit.slug, hit.at).append(hit),
    flush: (slug: string, at: number) => buffer(slug, at).flush(),
    rollup: (now: number) => namespace.getByName(rollupName).rollup(now),
  };
});

// @effect-diagnostics-next-line leakingRequirements:off -- Durable Object RPC needs the live event context, not the layer's initialization context.
export class Stats extends Context.Service<
  Stats,
  Effect.Success<typeof makeStats>
>()("Ratcast/Stats") {}

export const StatsLive = Layer.effect(Stats, makeStats);
