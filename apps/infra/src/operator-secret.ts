#!/usr/bin/env node

import { NodeRuntime } from "@effect/platform-node";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { readDeployment } from "../../../deploy/config.ts";
import type { Deployment } from "../../../deploy/config.ts";
import {
  argvRefusal,
  authRefusal,
  operatorTokenEnv,
  readEnvironment,
} from "./alchemy-guard.ts";

export class SecretRefused extends Schema.TaggedError<
  SecretRefused,
  { readonly brand: unique symbol }
>()("SecretRefused", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export const secretUrl = (accountId: string, scriptName: string) =>
  `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${scriptName}/secrets`;

const CloudflareReply = Schema.Struct({
  success: Schema.Boolean,
  errors: Schema.optional(
    Schema.Array(Schema.Struct({ code: Schema.Finite, message: Schema.String }))
  ),
});

const decodeReply = HttpIncomingMessage.schemaBodyJson(CloudflareReply);

const SecretList = Schema.Struct({
  success: Schema.Literal(true),
  result: Schema.Array(
    Schema.Struct({ name: Schema.String, type: Schema.String })
  ),
});

const decodeSecretList = HttpIncomingMessage.schemaBodyJson(SecretList);

export const putTimeout = Duration.seconds(30);

const nothingWritten = "so no secret was written";

export const listSecretNames = Effect.fn("listSecretNames")(function* listNames(
  config: Deployment,
  apiToken: Redacted.Redacted
) {
  const client = yield* HttpClient.HttpClient;

  const response = yield* client
    .execute(
      HttpClientRequest.get(
        secretUrl(config.accountId, config.workerName)
      ).pipe(HttpClientRequest.bearerToken(Redacted.value(apiToken)))
    )
    .pipe(
      Effect.mapError(
        (cause) =>
          new SecretRefused({
            message: `Listing the secrets on Worker ${config.workerName} failed, ${nothingWritten}. Fix: check the network and retry.`,
            cause,
          })
      )
    );

  if (response.status !== 200) {
    return yield* new SecretRefused({
      message: `Listing the secrets on Worker ${config.workerName} answered HTTP ${response.status}, ${nothingWritten}. Fix: ${response.status === 404 ? "deploy the Worker first" : "check the API token's Workers Scripts permissions"}, then retry.`,
    });
  }

  const list = yield* decodeSecretList(response).pipe(
    Effect.mapError(
      (cause) =>
        new SecretRefused({
          message: `Cloudflare's list of secrets on Worker ${config.workerName} was not a successful list of names, ${nothingWritten}. Fix: retry, and raise it with Cloudflare if it repeats.`,
          cause,
        })
    )
  );

  return list.result.map(({ name }) => name);
});

const ambiguousPut = (config: Deployment, name: string, what: string) =>
  new SecretRefused({
    message: `Cloudflare's answer to the ${name} PUT was ambiguous (${what}), so the secret may or may not be set on Worker ${config.workerName}. Not retrying. Reconcile by hand: 1. Re-list the binding metadata: GET ${secretUrl(config.accountId, config.workerName)} with CLOUDFLARE_API_TOKEN as the bearer, and look for the name ${name}. 2. ${name === operatorTokenEnv ? `Check auth live on an admin read: GET <deployed-worker-url>/api/ShowStatus/<slug> with ${name} as the bearer should answer 200 (before any show exists, anything but 401 means the token is accepted), and with a wrong bearer it should answer 401.` : "Prove stats with a scripted listener through the public media route, then read counts with the operator bearer."}`,
  });

const putSecret = Effect.fn("putWorkerSecret")(function* putSecret(
  config: Deployment,
  name: string,
  token: Redacted.Redacted,
  apiToken: Redacted.Redacted
) {
  const client = yield* HttpClient.HttpClient;

  const request = HttpClientRequest.put(
    secretUrl(config.accountId, config.workerName)
  ).pipe(
    HttpClientRequest.bearerToken(Redacted.value(apiToken)),
    HttpClientRequest.bodyJsonUnsafe({
      name,
      text: Redacted.value(token),
      type: "secret_text",
    })
  );

  const response = yield* client.execute(request).pipe(
    Effect.mapError(() =>
      ambiguousPut(config, name, "the request failed in transit")
    ),
    Effect.timeoutOrElse({
      duration: putTimeout,
      orElse: () =>
        Effect.fail(
          ambiguousPut(
            config,
            name,
            `no answer within ${Duration.format(putTimeout)}`
          )
        ),
    })
  );

  const reply = yield* Effect.option(decodeReply(response));
  const { status } = response;
  const ok = status >= 200 && status < 300;

  const confirmed = Option.exists(reply, ({ success }) => success);

  const codes = reply.pipe(
    Option.filter(({ success }) => !success),
    Option.map(({ errors }) => (errors ?? []).map(({ code }) => code)),
    Option.filter((found) => found.length > 0)
  );

  if (ok && confirmed) {
    return yield* Console.log(
      `Set ${name} as a secret on Worker ${config.workerName} in account ${config.accountId}.`
    );
  }

  return yield* Option.match(codes, {
    onNone: () =>
      ambiguousPut(
        config,
        name,
        `HTTP ${status} with ${Option.isSome(reply) ? "no error codes" : "a body this command can't read"}`
      ),
    onSome: (found) =>
      new SecretRefused({
        message: `Cloudflare refused the ${name} secret on Worker ${config.workerName} (HTTP ${status}, codes: ${found.join(", ")}), so nothing was written. Fix: check the API token's Workers Scripts edit permission and that the Worker is deployed.`,
      }),
  });
});

export const createWorkerSecret = Effect.fn("createWorkerSecret")(
  function* createWorkerSecret(
    config: Deployment,
    name: string,
    value: Redacted.Redacted
  ) {
    const apiToken = yield* Config.Redacted("CLOUDFLARE_API_TOKEN");

    if ((yield* listSecretNames(config, apiToken)).includes(name)) {
      return yield* new SecretRefused({
        message: `${name} is already set on Worker ${config.workerName}, so nothing was written. This command only creates it; rotating it is a separate, later operation.`,
      });
    }

    return yield* putSecret(config, name, value, apiToken);
  }
);

export const operatorSecret = Effect.fn("operatorSecret")(function* setSecret(
  args: readonly string[],
  config: Deployment
) {
  const environment = yield* readEnvironment;

  const refusal = Option.orElse(
    args.length > 0
      ? Option.some(
          `operator-secret takes no arguments. It reads ${operatorTokenEnv}, CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID from the environment.`
        )
      : Option.none(),
    () =>
      Option.orElse(argvRefusal(args, environment.operatorToken), () =>
        authRefusal(environment, config.accountId)
      )
  );

  if (Option.isSome(refusal)) {
    return yield* new SecretRefused({ message: refusal.value });
  }

  const token = environment.operatorToken.pipe(
    Option.filter((value) => Redacted.value(value).trim() !== "")
  );

  if (Option.isNone(token)) {
    return yield* new SecretRefused({
      message: `${operatorTokenEnv} is not set. Fix: export your operator token through the process environment.`,
    });
  }

  return yield* createWorkerSecret(config, operatorTokenEnv, token.value);
});

if (import.meta.main) {
  NodeRuntime.runMain(
    readDeployment().pipe(
      Effect.flatMap((config) => operatorSecret(process.argv.slice(2), config)),
      Effect.tapError((refused) => Console.error(refused.message)),
      Effect.provide(FetchHttpClient.layer)
    ),
    { disableErrorReporting: true }
  );
}
