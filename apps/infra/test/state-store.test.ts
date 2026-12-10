import type * as Cloudflare from "@alchemy.run/cloudflare";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { AuthProviders } from "alchemy";
import { AlchemyContext, AlchemyContextLive } from "alchemy/AlchemyContext";
import * as Provisioning from "alchemy/State/Provisioning";
import { State } from "alchemy/State/State";
import * as Cause from "effect/Cause";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

import example from "../../../deploy/example.config.ts";
import { ratcastStateWith } from "../src/state-store.ts";

type ProbeState = (
  options: Cloudflare.CloudflareStateOptions
) => Layer.Layer<State>;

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
  Layer.succeed(AuthProviders, {})
);

const withYes = (yes: boolean) =>
  Layer.mergeAll(
    services,
    Layer.effect(
      AlchemyContext,
      AlchemyContext.useSync((context) => ({
        ...context,
        updateStateStore: yes,
      }))
    ).pipe(Layer.provide(services))
  );

const probeStore: Provisioning.StoreRef = {
  backend: "cloudflare",
  label: `Cloudflare State Store '${example.stateStoreName}'`,
  configured: true,
};

const decisions = (wrap: (state: ProbeState) => Layer.Layer<State>) =>
  Effect.fn("decisions")(function* run(
    yes: boolean,
    environment: Record<string, string>
  ) {
    const attempts: string[] = [];
    const refusals: string[] = [];

    const decide = <A, E>(name: string, decision: Effect.Effect<A, E>) =>
      Effect.exit(decision).pipe(
        Effect.map((exit) =>
          Exit.isFailure(exit)
            ? refusals.push(`${name}: ${Cause.pretty(exit.cause)}`)
            : 0
        )
      );

    const probe = Layer.effectDiscard(
      Effect.gen(function* storeInit() {
        yield* decide(
          "bootstrap",
          Provisioning.deployMissing(
            probeStore,
            Effect.sync(() => attempts.push("bootstrap"))
          )
        );
        yield* decide(
          "upgrade",
          Provisioning.upgradeOutdated(
            { ...probeStore, observed: 1, expected: 2 },
            Effect.sync(() => attempts.push("upgrade"))
          )
        );
      })
    );

    const probing: ProbeState = () =>
      Layer.merge(
        Layer.succeed(State, Effect.die("the probe store is never read")),
        probe
      );

    yield* Layer.build(wrap(probing)).pipe(
      Effect.scoped,
      Effect.provide(withYes(yes)),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown(environment)
      )
    );

    return { attempts, refusals };
  });

const bare = decisions((state) =>
  state({ workerName: example.stateStoreName, accountId: example.accountId })
);

const ratcast = decisions((state) => ratcastStateWith(example, state));

const cases = [
  { yes: false, environment: {} },
  { yes: true, environment: {} },
  { yes: false, environment: { CI: "true" } },
  { yes: true, environment: { CI: "true" } },
  { yes: true, environment: { CI: "false" } },
];

it.effect(
  "control: in Alchemy beta.87, CI=true stops a state-store bootstrap only without --yes, and a CI deploy needs --yes",
  () =>
    Effect.gen(function* control() {
      expect((yield* bare(false, {})).attempts).toEqual(["bootstrap"]);
      expect((yield* bare(true, {})).attempts).toEqual([
        "bootstrap",
        "upgrade",
      ]);
      expect((yield* bare(false, { CI: "true" })).attempts).toEqual([]);
      expect((yield* bare(true, { CI: "true" })).attempts).toEqual([
        "bootstrap",
        "upgrade",
      ]);
    })
);

it.effect(
  "the Ratcast state layer never bootstraps or upgrades a state store, whatever --yes or CI say",
  () =>
    Effect.gen(function* neverBootstraps() {
      for (const { yes, environment } of cases) {
        const label = `--yes=${yes} ${JSON.stringify(environment)}`;
        const { attempts, refusals } = yield* ratcast(yes, environment);

        expect(attempts, label).toEqual([]);
        expect(refusals, label).toHaveLength(2);
        expect(refusals.join("\n"), label).toContain(
          `Cloudflare State Store '${example.stateStoreName}' not found. Run 'alchemy state bootstrap`
        );
        expect(refusals.join("\n"), label).toContain("is out of date");
      }
    })
);
