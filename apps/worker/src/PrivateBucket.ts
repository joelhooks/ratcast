import * as Cloudflare from "@alchemy.run/cloudflare";
import { retain } from "alchemy/RemovalPolicy";
import { Stage } from "alchemy/Stage";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { identity } from "effect/Function";
import * as Layer from "effect/Layer";

import { ProdNames } from "./ProdNames.ts";
import { rawPrefix, retentionDays } from "./stats/Rollup.ts";

export const prodStage = "prod";

const retainInProd =
  globalThis.__ALCHEMY_RUNTIME__ === true
    ? identity
    : retain(Stage.pipe(Effect.map((stage) => stage === prodStage)));

export const PrivateBucket = Effect.gen(function* privateBucket() {
  const stage = yield* Stage;
  const names = yield* ProdNames;

  const lifecycleRules = [rawPrefix, "stats/work/"].map((prefix, index) => ({
    id: index === 0 ? "ratcast-stats-raw" : "ratcast-stats-work",
    prefix,
    deleteObjectsTransition: {
      condition: { type: "Age" as const, maxAge: retentionDays * 86_400 },
    },
  }));

  return yield* Cloudflare.R2.Bucket(
    "RatcastPrivate",
    stage === prodStage && names !== null
      ? { name: names.bucketName, lifecycleRules }
      : { lifecycleRules }
  );
}).pipe(retainInProd);

export type R2 = Effect.Success<Cloudflare.R2.ReadWriteBucketClient["raw"]>;

export class PrivateObjects extends Context.Service<
  PrivateObjects,
  {
    readonly bucket: R2;
    readonly client: Cloudflare.R2.ReadWriteBucketClient;
  }
>()("Ratcast/PrivateObjects") {}

export const PrivateObjectsLive = Layer.effect(
  PrivateObjects,
  Effect.gen(function* privateObjects() {
    const declared = yield* PrivateBucket;
    const client = yield* Cloudflare.R2.ReadWriteBucket(declared);
    const env = yield* Cloudflare.WorkerEnvironment;

    // SAFETY: ReadWriteBucket above binds this bucket under its logical id, so the env entry is its native R2 binding.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- WorkerEnvironment is untyped; the binding above fixes this entry's type.
    const bucket = env.RatcastPrivate as R2;

    return { bucket, client };
  })
).pipe(Layer.provide(Cloudflare.R2.ReadWriteBucketBinding));
