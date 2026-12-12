import { toExecuteCapability } from "@rat-stack/capability/code-mode";
import { actions, Archive } from "@ratcast/reader/Capabilities";
import type { Library } from "@ratcast/reader/Types";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { constUndefined } from "effect/Function";
import * as Schema from "effect/Schema";

import { layerWorkerLoader, sandboxLimits } from "./ReaderSandbox.ts";
import type { WorkerLoaderBinding } from "./ReaderSandbox.ts";

export interface ReaderExecutor {
  readonly tool: {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: unknown;
  };
  readonly call: (
    library: Library,
    input: typeof Schema.Unknown.Type,
    client?: string
  ) => Effect.Effect<unknown, string>;
}

export const ReaderCode = Context.Reference<ReaderExecutor | undefined>(
  "Ratcast/ReaderCode",
  { defaultValue: constUndefined }
);

interface RateLimit {
  readonly limit: (options: {
    readonly key: string;
  }) => Promise<{ readonly success: boolean }>;
}

export interface ReaderBindings {
  readonly RATCAST_CODE_MODE?: string;
  readonly RATCAST_CODE_LOADER?: WorkerLoaderBinding;
  readonly RATCAST_CODE_GLOBAL?: RateLimit;
  readonly RATCAST_CODE_CLIENT?: RateLimit;
}

const limits = {
  ...sandboxLimits,
  maxToolCalls: 12,
  maxOutputBytes: 65_536,
};

const program = Schema.Struct({
  code: Schema.NonEmptyString.check(Schema.isMaxLength(8192)),
});

const decode = Schema.decodeUnknownEffect(program, {
  onExcessProperty: "error",
});

const permit = (limiter: RateLimit, key: string) =>
  Effect.tryPromise({
    try: () => limiter.limit({ key }),
    catch: () => "Code mode rate limit unavailable.",
  }).pipe(
    Effect.flatMap(({ success }) =>
      success ? Effect.void : Effect.fail("Code mode rate limit exceeded.")
    )
  );

const makeExecutor = (
  loader: WorkerLoaderBinding,
  clientLimit: RateLimit,
  globalLimit: RateLimit
): ReaderExecutor => {
  const { capability } = toExecuteCapability(actions, {
    ...limits,
    declarations: "signatures",
  });

  const { name, description } = capability.contract;
  const sandbox = layerWorkerLoader(loader, limits);

  const tool = {
    name,
    description,
    inputSchema: Schema.toJsonSchemaDocument(program).schema,
  };

  const call = Effect.fn("Ratcast.executeReaderCode")(function* call(
    library: Library,
    input: typeof Schema.Unknown.Type,
    client?: string
  ) {
    const decoded = yield* decode(input).pipe(
      Effect.mapError(() => "Expected a code string of 1 to 8192 characters.")
    );

    yield* permit(clientLimit, client ?? "unknown");
    yield* permit(globalLimit, "all");

    return yield* capability.handler(decoded).pipe(
      Effect.provideService(Archive, library),
      Effect.provide(sandbox),
      Effect.mapError((error) => error.message)
    );
  });

  return { tool, call };
};

export const readerCodeFrom = (
  bindings: ReaderBindings = {}
): ReaderExecutor | undefined => {
  const {
    RATCAST_CODE_LOADER: loader,
    RATCAST_CODE_CLIENT: clientLimit,
    RATCAST_CODE_GLOBAL: globalLimit,
  } = bindings;

  return bindings.RATCAST_CODE_MODE === "true" &&
    loader &&
    globalLimit &&
    clientLimit
    ? makeExecutor(loader, clientLimit, globalLimit)
    : undefined;
};
