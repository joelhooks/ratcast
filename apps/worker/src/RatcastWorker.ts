import * as Cloudflare from "@alchemy.run/cloudflare";
import { AlchemyContext } from "alchemy/AlchemyContext";
import { Stage } from "alchemy/Stage";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import { RatcastApp, ratcastLayer } from "./App.ts";
import { operatorTokenConfig, operatorTokenName } from "./OperatorToken.ts";
import { prodStage } from "./PrivateBucket.ts";
import { ProdNames } from "./ProdNames.ts";
import { R2ReleaseObjects } from "./R2ReleaseObjects.ts";
import { statsKeyName } from "./stats/Record.ts";

export const reconcileCron = "* * * * *";

export default class RatcastWorker extends Cloudflare.Worker<RatcastWorker>()(
  "Ratcast",
  Effect.gen(function* ratcastWorkerProps() {
    const stage = yield* Stage;
    const context = yield* Effect.serviceOption(AlchemyContext);
    const dev = Option.exists(context, ({ dev: local }) => local);
    const token = dev ? yield* operatorTokenConfig : Option.none();

    const localStats =
      dev &&
      (yield* Config.Boolean("RATCAST_LOCAL_STATS").pipe(
        Config.withDefault(false)
      ));

    const env: Record<string, Redacted.Redacted | string> = {};

    const origins = yield* Config.option(
      Config.String("RATCAST_MCP_ALLOWED_ORIGINS")
    );

    if (Option.isSome(origins)) {
      env.RATCAST_MCP_ALLOWED_ORIGINS = origins.value;
    }

    if (Option.isSome(token)) {
      env[operatorTokenName] = token.value;
    }

    if (localStats) {
      env[statsKeyName] = Redacted.make("synthetic-local-stats-key");
    }

    const props = { env, main: import.meta.url };

    const names = yield* ProdNames;

    return stage === prodStage && names !== null
      ? { ...props, name: names.workerName }
      : props;
  }),
  Effect.gen(function* hostRatcast() {
    const app = yield* RatcastApp;

    yield* Cloudflare.Workers.cron(reconcileCron, () =>
      Effect.all(
        [
          app.reconcile().pipe(
            Effect.tap((report) => Effect.logInfo("ratcast reconcile", report)),
            Effect.catchCause((cause) =>
              Effect.logError("ratcast reconcile failed", cause)
            )
          ),
          Clock.currentTimeMillis.pipe(
            Effect.flatMap(app.rollupStats),
            Effect.catchCause(() =>
              Effect.logWarning("ratcast stats rollup failed")
            )
          ),
        ],
        { concurrency: 2, discard: true }
      )
    );

    return { fetch: app.serve() };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Cloudflare.Workers.CronEventSourceLive,
        ratcastLayer(R2ReleaseObjects)
      )
    )
  )
) {}
