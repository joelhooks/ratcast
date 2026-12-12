import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import {
  ShowPageConfig,
  showPageOptions,
} from "../apps/worker/src/ShowPageConfig.ts";

const slug = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
  Schema.isMaxLength(63)
);

const hostname = Schema.String.check(
  Schema.isMaxLength(253),
  Schema.isPattern(
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,58}[a-z0-9])$/iu
  )
);

const deploymentFields = {
  accountId: Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/iu)),
  stateStoreName: slug.check(Schema.isMaxLength(54)),
  workerName: slug,
  bucketName: slug.check(Schema.isMinLength(3)),
  profile: slug,
  domain: Schema.optionalKey(hostname),
  redirectHosts: Schema.optionalKey(Schema.Array(hostname)),
  homeShow: Schema.optionalKey(
    Schema.toEncoded(ShowPageConfig.fields.homeShow)
  ),
  ...showPageOptions,
};

export const DeploymentSchema = Schema.Struct(deploymentFields).check(
  Schema.makeFilter((config) => {
    const redirects =
      config.redirectHosts?.map((host) => host.toLowerCase()) ?? [];

    if (redirects.length > 0 && config.domain === undefined) {
      return "redirectHosts requires a primary domain.";
    }

    return (
      (!redirects.includes(config.domain?.toLowerCase() ?? "") &&
        new Set(redirects).size === redirects.length) ||
      "redirectHosts must be unique and distinct from the primary domain."
    );
  })
);

export type Deployment = typeof DeploymentSchema.Type;

export class DeploymentRefused extends Schema.TaggedError<DeploymentRefused>()(
  "DeploymentRefused",
  { message: Schema.String }
) {}

const Fields = Schema.Record(Schema.String, Schema.Unknown);

const record = Schema.decodeUnknownOption(Fields);

const decode = Schema.decodeUnknownResult(DeploymentSchema);

export const readDeployment = Effect.fn("Ratcast.readDeployment")(
  function* readDeployment() {
    const name = yield* Config.String("RATCAST_DEPLOY_CONFIG").pipe(
      Config.withDefault("local")
    );

    if (!Schema.is(slug)(name)) {
      return yield* new DeploymentRefused({
        message:
          "RATCAST_DEPLOY_CONFIG must be a lowercase deploy config name (for example, local).",
      });
    }

    const filename = `${name}.config.ts`;
    const location = new URL(filename, import.meta.url);

    const loaded = yield* Effect.tryPromise({
      try: async () => record(await import(location.href)),
      catch: () =>
        new DeploymentRefused({
          message: `Cannot load deploy/${filename}. Copy deploy/example.config.ts and set accountId, stateStoreName, workerName, bucketName and profile.`,
        }),
    });

    const source = Option.isSome(loaded)
      ? record(loaded.value.default)
      : Option.none();

    const fields = Option.getOrElse(source, (): typeof Fields.Type => ({}));
    const result = decode(fields);

    if (Result.isSuccess(result)) {
      if (result.success.stateStoreName === result.success.workerName) {
        return yield* new DeploymentRefused({
          message: `Invalid deploy/${filename}: stateStoreName must differ from workerName.`,
        });
      }

      return result.success;
    }

    return yield* new DeploymentRefused({
      message: `Invalid deploy/${filename}: ${result.failure.message}`,
    });
  }
);
