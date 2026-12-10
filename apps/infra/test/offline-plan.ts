import { NodeServices } from "@effect/platform-node";
import { AuthProviders, Stage } from "alchemy";
import { AlchemyContext, AlchemyContextLive } from "alchemy/AlchemyContext";
import * as Apply from "alchemy/Apply";
import { provideFreshArtifactStore } from "alchemy/Artifacts";
import { formatPlanLines } from "alchemy/Cli/LoggingCli";
import * as Plan from "alchemy/Plan";
import type { ProviderService } from "alchemy/Provider";
import { inMemoryState } from "alchemy/State/InMemoryState";
import type { ResourceState } from "alchemy/State/ResourceState";
import { encodeState } from "alchemy/State/StateEncoding";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";

import type { Deployment } from "../../../deploy/config.ts";
import { ratcastStack } from "../stack.ts";

export const sentinel = "sentinel-operator-token-4f1d9c2b7e";

export const statsSentinel = "sentinel-real-stats-key-not-for-alchemy";

const fakeAttributes = (config: Deployment) => ({
  accountId: config.accountId,
  bucketName: config.bucketName,
  url: "https://podcasts.example.test",
  workerName: config.workerName,
  workflowName: `${config.workerName}-workflow`,
});

const providerKey = (type: string) =>
  Context.Service<ProviderService, ProviderService>()(type);

const offlineProvider = (type: string, config: Deployment) =>
  Layer.succeed(providerKey(type), {
    precreate: () => Effect.succeed(fakeAttributes(config)),
    reconcile: () => Effect.succeed(fakeAttributes(config)),
    delete: () => Effect.void,
    list: () => Effect.succeed([]),
  });

const offlineProviders = (config: Deployment) =>
  Layer.mergeAll(
    offlineProvider("Cloudflare.Worker", config),
    offlineProvider("Cloudflare.R2.Bucket", config),
    offlineProvider("Cloudflare.Workflow", config),
    offlineProvider("Cloudflare.Domain.Backfill", config)
  );

const services = Layer.mergeAll(
  AlchemyContextLive.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        NodeServices.layer,
        SecureRandom.layerWebCrypto,
        Digest.layerWebCrypto
      )
    )
  ),
  Layer.succeed(AuthProviders, {}),
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("offline-plan-must-not-call-the-network"))
  )
);

export const offlinePlan = (config: Deployment, dev: boolean, apply = false) =>
  Effect.gen(function* planAndRecord() {
    const store: Record<
      string,
      Record<string, Record<string, ResourceState>>
    > = {};

    const compiled = yield* ratcastStack(config, {
      providerOverrides: offlineProviders(config),
      state: inMemoryState(store),
    });

    return yield* Effect.gen(function* planAndApply() {
      const plan = yield* Plan.make(compiled);

      const rendered = [
        ...formatPlanLines(plan),
        ...formatPlanLines(plan, { detailed: true }),
        JSON.stringify(encodeState(Plan.describePlan(plan))),
      ].join("\n");

      if (apply) {
        yield* Apply.apply(plan);
      }

      return { rendered, written: JSON.stringify(encodeState(store)) };
    }).pipe(
      provideFreshArtifactStore,
      Effect.provide(Layer.succeedContext(compiled.services))
    );
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        services,
        Layer.effect(
          AlchemyContext,
          AlchemyContext.useSync((context) => ({ ...context, dev }))
        ).pipe(Layer.provide(services))
      )
    ),
    Effect.provideService(Stage, "prod"),
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown({
        RATCAST_OPERATOR_TOKEN: sentinel,
        RATCAST_STATS_KEY: statsSentinel,
        RATCAST_LOCAL_STATS: true,
      })
    )
  );
