import * as Cloudflare from "@alchemy.run/cloudflare";
import { Podcast } from "@ratcast/domain/Podcast/Podcast.aggregate";
import { PublishRetry } from "@ratcast/domain/Publishing/PublishRetry";
import type { PublishRetryPolicy } from "@ratcast/domain/Publishing/PublishRetry";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";

import { RatcastApp, ratcastLayer } from "../../src/App.ts";
import {
  operatorTokenConfig,
  operatorTokenName,
} from "../../src/OperatorToken.ts";
import { PrivateObjects } from "../../src/PrivateBucket.ts";
import { showPageEnv } from "../../src/ShowPageConfig.ts";
import { statsKeyConfig, statsKeyName } from "../../src/stats/Record.ts";
import { Stats } from "../../src/stats/StatsBuffer.ts";
import { StatsRoutes } from "./StatsRoutes.ts";
import { TestReleaseObjects } from "./TestReleaseObjects.ts";
import { TestRoutes } from "./TestRoutes.ts";

const fakePublishers = Effect.gen(function* fakePublishers() {
  const { bucket } = yield* PrivateObjects;

  return ["podcast-index", "podping"].map((name) => ({
    name,
    send: (url: string) =>
      Effect.gen(function* attempt() {
        if (url !== "https://podcasts.example.test/shows/announce/feed.xml") {
          return true;
        }

        const key = `test-announce/${name}`;
        const count = yield* Effect.promise(() => bucket.get(key));

        const next =
          (count === null
            ? 0
            : Number(yield* Effect.promise(() => count.text()))) + 1;

        yield* Effect.promise(() => bucket.put(key, String(next)));

        return name !== "podcast-index" || next > 1;
      }),
  }));
});

export const brokenShow = "s13-broken";

export const testRetry: PublishRetryPolicy = {
  times: 3,
  base: "400 millis",
  cap: "2000 millis",
};

export default class RatcastTestWorker extends Cloudflare.Worker<RatcastTestWorker>()(
  "RatcastTest",
  Effect.gen(function* ratcastTestWorkerProps() {
    const token = yield* operatorTokenConfig;
    const statsKey = yield* statsKeyConfig;

    const page = yield* Config.option(Config.String(showPageEnv));
    const env: Record<string, Redacted.Redacted | string> = {};

    if (Option.isSome(page)) {
      env[showPageEnv] = page.value;
    }

    if (Option.isSome(token)) {
      env[operatorTokenName] = token.value;
    }

    if (Option.isSome(statsKey)) {
      env[statsKeyName] = statsKey.value;
    }

    return {
      env: { ...env, RATCAST_MCP_ALLOWED_ORIGINS: "https://mcp.example.test" },
      main: import.meta.url,
    };
  }),
  Effect.gen(function* hostRatcastTest() {
    const { client } = yield* PrivateObjects;

    const app = yield* RatcastApp.pipe(
      Effect.updateService(Stats, (stats) => ({
        ...stats,
        append: (hit) =>
          hit.slug === "slow-stats"
            ? Effect.sleep("5 seconds").pipe(
                Effect.andThen(client.put("test/stats-failed", "1")),
                Effect.andThen(
                  Effect.die(new Error("synthetic recorder fault"))
                ),
                Effect.orDie
              )
            : stats.append(hit),
      })),
      Effect.updateService(Podcast, (podcasts) => ({
        ...podcasts,
        get: (slug) =>
          slug === brokenShow
            ? Effect.die(new Error(`test fault: ${brokenShow} cannot be read`))
            : podcasts.get(slug),
      }))
    );

    const routes = yield* TestRoutes;
    const statsRoutes = yield* StatsRoutes;

    return {
      fetch: app.serve((request, path) =>
        path.startsWith("/__stats/")
          ? statsRoutes(request, path)
          : routes(request, path)
      ),
    };
  }).pipe(
    Effect.provide(
      ratcastLayer(TestReleaseObjects, fakePublishers).pipe(
        Layer.provide(Layer.succeed(PublishRetry, testRetry))
      )
    )
  )
) {}
