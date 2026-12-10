import * as Cloudflare from "@alchemy.run/cloudflare";
import { AlchemyContext } from "alchemy/AlchemyContext";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import type { Deployment } from "../../../deploy/config.ts";

const withoutStoreUpdates = Layer.unwrap(
  Effect.serviceOption(AlchemyContext).pipe(
    Effect.map(
      Option.match({
        onNone: () => Layer.empty,
        onSome: (context) =>
          Layer.succeed(AlchemyContext, {
            ...context,
            updateStateStore: false,
          }),
      })
    )
  )
);

export const neverBootstrap = Layer.mergeAll(
  ConfigProvider.layerAdd(ConfigProvider.fromUnknown({ CI: "true" }), {
    asPrimary: true,
  }),
  withoutStoreUpdates
);

export const ratcastStateWith = <Out, E, In>(
  config: Deployment,
  state: (options: Cloudflare.CloudflareStateOptions) => Layer.Layer<Out, E, In>
) =>
  state({
    workerName: config.stateStoreName,
    accountId: config.accountId,
  }).pipe(Layer.provide(neverBootstrap));

export const ratcastState = (config: Deployment) =>
  ratcastStateWith(config, Cloudflare.state);
