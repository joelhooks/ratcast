import * as Context from "effect/Context";

import type { ShowPageConfig } from "./ShowPageConfig.ts";

export const ProdNames = Context.Reference<{
  readonly workerName: string;
  readonly bucketName: string;
  readonly domain?: string;
  readonly redirectHosts?: readonly string[];
  readonly showPage?: typeof ShowPageConfig.Encoded;
} | null>("Ratcast/ProdNames", { defaultValue: () => null });
