import * as Cloudflare from "@alchemy.run/cloudflare";
import { AlchemyContext } from "alchemy/AlchemyContext";
import { Stage } from "alchemy/Stage";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { RatcastApp, ratcastLayer } from "./App.ts";
import { operatorTokenConfig, operatorTokenName } from "./OperatorToken.ts";
import { prodStage } from "./PrivateBucket.ts";
import { ProdNames } from "./ProdNames.ts";
import { R2ReleaseObjects } from "./R2ReleaseObjects.ts";
import { ReaderCode, readerCodeFrom } from "./ReaderCode.ts";
import { showPageEnv } from "./ShowPageConfig.ts";
import { ReaderVersion } from "./StaticReader.ts";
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

    const names = yield* ProdNames;

    const showPage = stage === prodStage || dev ? names?.showPage : undefined;

    if (showPage) {
      env[showPageEnv] = JSON.stringify(showPage);
    }

    const enableCode = yield* Config.Boolean("RATCAST_CODE_MODE").pipe(
      Config.withDefault(false)
    );

    const bindings = enableCode
      ? {
          ...env,
          RATCAST_CODE_MODE: "true",
          RATCAST_CODE_LOADER: Cloudflare.WorkerLoader("RATCAST_CODE_LOADER"),
          RATCAST_CODE_CLIENT: Cloudflare.RateLimit("RATCAST_CODE_CLIENT", {
            namespaceId: 60_201,
            simple: { limit: 6, period: 60 },
          }),
          RATCAST_CODE_GLOBAL: Cloudflare.RateLimit("RATCAST_CODE_GLOBAL", {
            namespaceId: 60_202,
            simple: { limit: 300, period: 60 },
          }),
        }
      : env;

    const base = { env: bindings, main: import.meta.url };

    const props = showPage
      ? { ...base, assets: new URL("../dist/player", import.meta.url).pathname }
      : base;

    if (stage !== prodStage || names === null) {
      return props;
    }

    const named = showPage
      ? {
          ...props,
          name: names.workerName,
          cache: { enabled: true },
          env: {
            ...bindings,
            RATCAST_VERSION:
              Cloudflare.Workers.VersionMetadata("RATCAST_VERSION"),
          },
        }
      : { ...props, name: names.workerName };

    if (names.domain === undefined) {
      return named;
    }

    const redirects = [...(names.redirectHosts ?? [])];

    const domain =
      redirects.length === 0 ? names.domain : { name: names.domain, redirects };

    return { ...named, domain };
  }),
  Effect.gen(function* hostRatcast() {
    const bindings = yield* Cloudflare.WorkerEnvironment;
    const code = readerCodeFrom(bindings);

    const metadata = Schema.decodeUnknownOption(
      Schema.Struct({ id: Schema.NonEmptyString })
    )(bindings.RATCAST_VERSION);

    const version = Option.getOrUndefined(metadata)?.id;

    const app = yield* RatcastApp.pipe(
      Effect.provideService(ReaderCode, code),
      Effect.provideService(ReaderVersion, version)
    );

    yield* Cloudflare.Workers.cron(reconcileCron, () =>
      Effect.all(
        [
          app.refreshReader(),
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

    const fetch = app
      .serve()
      .pipe(
        Effect.map((response) =>
          version === undefined ||
          response.headers["x-ratcast-cache"] === "static"
            ? response
            : HttpResponse.setHeader(
                response,
                "cache-control",
                response.headers["content-type"]?.startsWith("text/html") ===
                  true
                  ? "private, no-store, no-transform"
                  : "private, no-store"
              )
        )
      );

    return { fetch };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Cloudflare.Workers.CronEventSourceLive,
        ratcastLayer(R2ReleaseObjects)
      )
    )
  )
) {}
