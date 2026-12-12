import { ProdNames } from "@ratcast/worker/ProdNames";
import RatcastWorker from "@ratcast/worker/RatcastWorker";
import * as Alchemy from "alchemy";
import { retain } from "alchemy/RemovalPolicy";
import type { StackServices } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import type { State } from "alchemy/State/State";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { Deployment } from "../../deploy/config.ts";
import { ratcastProviders } from "./src/providers.ts";
import { ratcastState } from "./src/state-store.ts";

const program = Effect.gen(function* stack() {
  const stage = yield* Stage;
  const worker = yield* RatcastWorker.pipe(retain(stage === "prod"));

  return { url: worker.url };
});

export const ratcastStack = <Overrides = never>(
  config: Deployment,
  options: {
    readonly providerOverrides?: Layer.Layer<Overrides>;
    readonly state?: Layer.Layer<State, never, StackServices>;
  } = {}
) => {
  const {
    workerName,
    bucketName,
    domain,
    redirectHosts,
    homeShow,
    coverIcon,
    listenLinks,
    appleId,
    sourceRepo,
  } = config;

  const base = { workerName, bucketName };

  const names =
    domain === undefined
      ? base
      : { ...base, domain, redirectHosts: redirectHosts ?? [] };

  const worker =
    homeShow === undefined
      ? names
      : {
          ...names,
          showPage: { homeShow, coverIcon, listenLinks, appleId, sourceRepo },
        };

  return Alchemy.Stack(
    "Ratcast",
    {
      providers: Layer.merge(
        ratcastProviders(config),
        options.providerOverrides ?? Layer.empty
      ),
      state: options.state ?? ratcastState(config),
    },
    program.pipe(Effect.provideService(ProdNames, worker))
  );
};
