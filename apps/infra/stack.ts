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
) =>
  Alchemy.Stack(
    "Ratcast",
    {
      providers: Layer.merge(
        ratcastProviders(config),
        options.providerOverrides ?? Layer.empty
      ),
      state: options.state ?? ratcastState(config),
    },
    program.pipe(
      Effect.provideService(ProdNames, {
        workerName: config.workerName,
        bucketName: config.bucketName,
      })
    )
  );
