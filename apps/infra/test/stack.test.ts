import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { createWorkerName } from "@alchemy.run/cloudflare/Workers/WorkerName";
import { generateWorkflowName } from "@alchemy.run/cloudflare/Workflows/WorkflowName";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { operatorTokenName } from "@ratcast/worker/OperatorToken";
import { reconcileCron } from "@ratcast/worker/RatcastWorker";
import { AuthProviders, Stage } from "alchemy";
import { AlchemyContext, AlchemyContextLive } from "alchemy/AlchemyContext";
import { createPhysicalName } from "alchemy/PhysicalName";
import { ResourceContext } from "alchemy/ResourceContext";
import { Stack } from "alchemy/Stack";
import * as Cause from "effect/Cause";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import example from "../../../deploy/example.config.ts";
import { pinProviders } from "../src/providers.ts";
import { ratcastStateWith } from "../src/state-store.ts";
import { ratcastStack } from "../stack.ts";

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
    HttpClient.make(() =>
      Effect.die("stack-declaration-must-not-call-provider")
    )
  )
);

const compile = (stage: string, dev = false) =>
  ratcastStack(example).pipe(
    Effect.provide(
      Layer.mergeAll(
        services,
        Layer.effect(
          AlchemyContext,
          AlchemyContext.useSync((context) => ({ ...context, dev }))
        ).pipe(Layer.provide(services))
      )
    ),
    Effect.provideService(Stage, stage),
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown({
        RATCAST_OPERATOR_TOKEN: "synthetic-plan-token",
        RATCAST_LOCAL_STATS: true,
      })
    )
  );

const decodeNamed = Schema.decodeUnknownOption(
  Schema.Struct({ name: Schema.optional(Schema.String) })
);

const durable = (type: string) =>
  ["Cloudflare.Worker", "Cloudflare.R2Bucket", "Cloudflare.R2.Bucket"].includes(
    type
  );

it.effect(
  "prod names the Worker ratcast and the bucket ratcast-private, and retains both",
  () =>
    Effect.gen(function* prodStack() {
      const compiled = yield* compile("prod");
      const resources = Object.values(compiled.resources);

      const summary = resources
        .filter((resource) => durable(resource.Type))
        .map((resource) => ({
          type: resource.Type,
          name: Option.getOrUndefined(decodeNamed(resource.Props))?.name,
          removal: resource.RemovalPolicy,
        }));

      expect(summary).toEqual(
        expect.arrayContaining([
          { type: "Cloudflare.Worker", name: "ratcast", removal: "retain" },
          expect.objectContaining({
            name: "ratcast-private",
            removal: "retain",
          }),
        ])
      );
      expect(
        resources.filter((resource) => resource.Type.includes("R2"))
      ).toHaveLength(1);
    }),
  { timeout: 30_000 }
);

it.effect(
  "lane stages get generated names and destroy what they made",
  () =>
    Effect.gen(function* laneStack() {
      const compiled = yield* compile("lane-slice-one");

      for (const resource of Object.values(compiled.resources)) {
        if (durable(resource.Type)) {
          expect(resource.RemovalPolicy, resource.Type).toBe("destroy");
          expect(
            Option.getOrUndefined(decodeNamed(resource.Props))?.name,
            resource.Type
          ).toBeUndefined();
        }
      }
    }),
  { timeout: 30_000 }
);

const WorkerBindings = Schema.Array(
  Schema.Struct({
    sid: Schema.String,
    data: Schema.Struct({
      bindings: Schema.optional(
        Schema.Array(
          Schema.Struct({
            type: Schema.String,
            name: Schema.String,
            className: Schema.optional(Schema.String),
          })
        )
      ),
      crons: Schema.optional(Schema.Array(Schema.String)),
    }),
  })
);

const decodeBindings = Schema.decodeUnknownEffect(WorkerBindings);

const decodeEnv = Schema.decodeUnknownOption(
  Schema.Struct({
    env: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  })
);

const domainClasses = [
  "Ratcast.ArmSchedulePolicy",
  "Ratcast.DomainDirectory",
  "Ratcast.GrantAggregate",
  "Ratcast.PodcastAggregate",
  "Ratcast.PublishReleaseWorkflow",
  "Ratcast.ShowStatusView",
  "Ratcast.ShowStatusViewRun",
  "Ratcast.StartPublishingPolicy",
  "StatsBuffer",
];

it.effect(
  "the Worker binds the reconcile cron and every Domain Durable Object class; a live deploy never binds the operator token, local dev binds it as a secret",
  () =>
    Effect.gen(function* workerBindings() {
      const compiled = yield* compile("prod");
      const bound = yield* decodeBindings(compiled.bindings.Ratcast);
      const all = bound.flatMap((binding) => binding.data.bindings ?? []);

      expect(bound.flatMap((binding) => binding.data.crons ?? [])).toEqual([
        reconcileCron,
      ]);
      expect(
        [
          ...new Set(
            all.flatMap((binding) =>
              binding.type === "durable_object_namespace"
                ? [binding.className ?? ""]
                : []
            )
          ),
        ].toSorted()
      ).toEqual(domainClasses);
      expect(
        all.filter(
          (binding) =>
            binding.name === operatorTokenName ||
            binding.name === "RATCAST_STATS_KEY"
        )
      ).toEqual([]);
      expect(
        Option.flatMap(
          decodeEnv(compiled.resources.Ratcast?.Props),
          ({ env }) => Option.fromNullishOr(env)
        ).pipe(
          Option.map(Object.keys),
          Option.getOrElse((): string[] => [])
        )
      ).toEqual([]);

      const local = yield* compile("prod", true);

      expect(
        (yield* decodeBindings(local.bindings.Ratcast))
          .flatMap((binding) => binding.data.bindings ?? [])
          .filter(
            (binding) =>
              binding.name === operatorTokenName ||
              binding.name === "RATCAST_STATS_KEY"
          )
          .map((binding) => binding.type)
      ).toEqual(["secret_text", "secret_text"]);
    }),
  { timeout: 30_000 }
);

const pinnedCredentials = (accountId: string) =>
  Layer.succeed(
    CloudflareEnvironment,
    Effect.succeed({
      type: "apiToken" as const,
      apiToken: Redacted.make("not-a-token"),
      accountId,
      source: { type: "stored" as const },
    })
  );

const buildPinned = (environment: Layer.Layer<CloudflareEnvironment>) =>
  Layer.build(pinProviders(environment, example.accountId)).pipe(
    Effect.scoped,
    Effect.exit
  );

it.effect(
  "the stack is pinned to Ratcast's Cloudflare account: the state store takes it explicitly and the providers refuse any other",
  () =>
    Effect.gen(function* accountPinned() {
      const foreign = "1".repeat(32);
      const stateOptions: Cloudflare.CloudflareStateOptions[] = [];

      ratcastStateWith(example, (options) => {
        stateOptions.push(options);

        return Cloudflare.state(options);
      });

      expect(stateOptions).toEqual([
        {
          workerName: example.stateStoreName,
          accountId: example.accountId,
        },
      ]);

      expect(
        Exit.isSuccess(yield* buildPinned(pinnedCredentials(example.accountId)))
      ).toBe(true);
      expect(
        Exit.isSuccess(
          yield* buildPinned(pinnedCredentials(example.accountId.toUpperCase()))
        )
      ).toBe(true);

      const refused = yield* buildPinned(pinnedCredentials(foreign));

      expect(Exit.isFailure(refused)).toBe(true);
      expect(Exit.isFailure(refused) && Cause.pretty(refused.cause)).toContain(
        `pinned to Cloudflare account ${example.accountId}`
      );

      expect(
        Exit.isSuccess(
          yield* buildPinned(
            Layer.succeed(
              CloudflareEnvironment,
              Effect.die("Cloudflare is not configured")
            )
          )
        )
      ).toBe(true);
    })
);

it.effect(
  "prod retains every resource, including the Worker that hosts the Domain's Durable Object namespaces; lanes destroy every resource",
  () =>
    Effect.gen(function* retention() {
      const prod = yield* compile("prod");
      const lane = yield* compile("lane-slice-one");

      for (const resource of Object.values(prod.resources)) {
        expect(resource.RemovalPolicy, resource.LogicalId).toBe("retain");
      }

      for (const resource of Object.values(lane.resources)) {
        expect(resource.RemovalPolicy, resource.LogicalId).toBe("destroy");
      }

      const namespaces = (yield* decodeHosted(prod.bindings.Ratcast))
        .flatMap((binding) => binding.data.bindings ?? [])
        .filter((binding) => binding.type === "durable_object_namespace");

      expect(namespaces.length).toBeGreaterThan(0);
      expect(
        namespaces.filter((binding) => binding.scriptName !== undefined)
      ).toEqual([]);
      expect(
        Object.values(prod.resources)
          .filter((resource) => resource.Type === "Cloudflare.Worker")
          .map((resource) => [resource.LogicalId, resource.RemovalPolicy])
      ).toEqual([["Ratcast", "retain"]]);
    })
);

const HostedBindings = Schema.Array(
  Schema.Struct({
    data: Schema.Struct({
      bindings: Schema.optional(
        Schema.Array(
          Schema.Struct({
            type: Schema.String,
            scriptName: Schema.optional(Schema.String),
          })
        )
      ),
    }),
  })
);

const decodeHosted = Schema.decodeUnknownEffect(HostedBindings);

const NamedProps = Schema.Struct({
  name: Schema.optional(Schema.String),
  className: Schema.optional(Schema.String),
});

const decodeNamedProps = Schema.decodeUnknownEffect(NamedProps);

const physicalNames = (stage: string) =>
  Effect.gen(function* names() {
    const compiled = yield* compile(stage);
    const resources = Object.values(compiled.resources);
    const named: Record<string, string> = {};

    const inResource = <A, E, R>(
      resource: (typeof resources)[number],
      effect: Effect.Effect<A, E, R>
    ) =>
      effect.pipe(
        Effect.provideService(ResourceContext, {
          logicalId: resource.LogicalId,
          fqn: resource.FQN,
          instanceId: "0".repeat(32),
          type: resource.Type,
        }),
        Effect.provideService(Stack, compiled),
        Effect.provideService(Stage, stage)
      );

    for (const resource of resources) {
      const props = yield* decodeNamedProps(resource.Props);

      if (resource.Type === "Cloudflare.Worker") {
        named[resource.LogicalId] = yield* inResource(
          resource,
          createWorkerName(resource.LogicalId, props.name)
        );
      } else if (resource.Type === "Cloudflare.R2.Bucket") {
        named[resource.LogicalId] =
          props.name ??
          (yield* inResource(
            resource,
            createPhysicalName({ id: resource.LogicalId, maxLength: 63 })
          )).toLowerCase();
      }
    }

    for (const resource of resources) {
      const props = yield* decodeNamedProps(resource.Props);

      if (resource.Type === "Cloudflare.Workflow") {
        named[resource.LogicalId] = yield* generateWorkflowName(
          named.Ratcast ?? "",
          props.className ?? ""
        );
      } else if (resource.Type === "Cloudflare.Domain.Backfill") {
        named[resource.LogicalId] = "runs-the-domain-workflow";
      }
    }

    return { compiled, named, resources };
  });

it.effect(
  "every resource Ratcast creates is named ratcast or ratcast-*, and respects the stage retention settings",
  () =>
    Effect.gen(function* naming() {
      const ratcastName = /^ratcast(?:-[a-z0-9-]+)?$/u;

      for (const stage of ["prod", "lane-slice-one"]) {
        const { compiled, named, resources } = yield* physicalNames(stage);

        expect(compiled.name.toLowerCase(), stage).toBe("ratcast");
        expect(
          resources.map((resource) => resource.Type).toSorted(),
          stage
        ).toEqual([
          "Cloudflare.Domain.Backfill",
          "Cloudflare.R2.Bucket",
          "Cloudflare.Worker",
          "Cloudflare.Workflow",
        ]);

        for (const resource of resources) {
          if (resource.Type !== "Cloudflare.Domain.Backfill") {
            expect(
              named[resource.LogicalId],
              `${stage} ${resource.LogicalId}`
            ).toMatch(ratcastName);
          }
        }

        if (stage === "prod") {
          expect(named).toMatchObject({
            Ratcast: "ratcast",
            RatcastPrivate: "ratcast-private",
          });
        }
      }
    })
);
