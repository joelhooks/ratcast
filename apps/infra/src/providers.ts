import * as Cloudflare from "@alchemy.run/cloudflare";
import type { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Layer from "effect/Layer";

import type { Deployment } from "../../../deploy/config.ts";
import { accountPin } from "./account.ts";

export const pinProviders = <A, R>(
  base: Layer.Layer<A | CloudflareEnvironment, never, R>,
  accountId: string
) => accountPin(accountId).pipe(Layer.provideMerge(base));

export const ratcastProviders = (config: Deployment) =>
  pinProviders(
    Layer.mergeAll(Cloudflare.providers(), DomainCloudflare.providers()),
    config.accountId
  );
