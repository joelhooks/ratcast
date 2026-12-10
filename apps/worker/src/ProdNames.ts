import * as Context from "effect/Context";

export const ProdNames = Context.Reference<{
  readonly workerName: string;
  readonly bucketName: string;
} | null>("Ratcast/ProdNames", { defaultValue: () => null });
