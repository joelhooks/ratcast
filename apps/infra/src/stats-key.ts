#!/usr/bin/env node

import { NodeRuntime } from "@effect/platform-node";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import { readDeployment } from "../../../deploy/config.ts";
import type { Deployment } from "../../../deploy/config.ts";
import { authRefusal, readEnvironment } from "./alchemy-guard.ts";
import { createWorkerSecret, SecretRefused } from "./operator-secret.ts";

const name = "RATCAST_STATS_KEY";

export const statsKey = Effect.fn("statsKey")(function* statsKey(
  args: readonly string[],
  config: Deployment
) {
  if (args.length > 0) {
    return yield* new SecretRefused({
      message: `stats-key takes no arguments. Inject ${name}, CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID through the environment.`,
    });
  }

  const refusal = authRefusal(yield* readEnvironment, config.accountId);

  if (Option.isSome(refusal)) {
    return yield* new SecretRefused({ message: refusal.value });
  }

  const key = yield* Config.option(Config.Redacted(name));

  if (
    Option.isNone(key) ||
    !/^[A-Za-z0-9_-]{43}$/u.test(Redacted.value(key.value))
  ) {
    return yield* new SecretRefused({
      message: `Inject ${name} as a 32-byte random, unpadded base64url secret.`,
    });
  }

  return yield* createWorkerSecret(config, name, key.value);
});

if (import.meta.main) {
  NodeRuntime.runMain(
    readDeployment().pipe(
      Effect.flatMap((config) => statsKey(process.argv.slice(2), config)),
      Effect.tapError(({ message }) => Console.error(message)),
      Effect.provide(FetchHttpClient.layer)
    ),
    { disableErrorReporting: true }
  );
}
