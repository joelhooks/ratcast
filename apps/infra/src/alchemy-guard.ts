#!/usr/bin/env node

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { readDeployment } from "../../../deploy/config.ts";
import type { Deployment } from "../../../deploy/config.ts";
import { sameAccount } from "./account-id.ts";

export class GuardRefused extends Schema.TaggedError<
  GuardRefused,
  { readonly brand: unique symbol }
>()("GuardRefused", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export type GuardDecision = Data.TaggedEnum<{
  Refuse: { readonly message: string };
  Run: { readonly args: readonly string[]; readonly profile: string };
}>;

export const Decision = Data.taggedEnum<GuardDecision>();

export const operatorTokenEnv = "RATCAST_OPERATOR_TOKEN";

export interface GuardEnvironment {
  readonly profile: Option.Option<string>;
  readonly accountId: Option.Option<string>;
  readonly apiToken: boolean;
  readonly operatorToken: Option.Option<Redacted.Redacted>;
  readonly ci: Option.Option<string>;
}

export interface GuardFiles {
  readonly savedCloudflareProfile: boolean;
  readonly dotEnv: boolean;
}

const guarded = new Set(["plan", "deploy", "destroy"]);

const profileFlag = /^--profile=(?<name>.*)$/u;

const blankToNone = Option.filter((value: string) => value.trim() !== "");

export const profileFlags = (args: readonly string[]) => {
  const found: Option.Option<string>[] = [];

  for (const [index, arg] of args.entries()) {
    if (arg === "--profile") {
      found.push(blankToNone(Option.fromNullishOr(args[index + 1])));
    }

    const inline = profileFlag.exec(arg)?.groups?.name;

    if (inline !== undefined) {
      found.push(blankToNone(Option.some(inline)));
    }
  }

  return found;
};

export const argvRefusal = (
  args: readonly string[],
  operatorToken: Option.Option<Redacted.Redacted>
): Option.Option<string> => {
  if (
    args.some((arg) => arg === "--env-file" || arg.startsWith("--env-file="))
  ) {
    return Option.some(
      "--env-file overrides the process environment, so Cloudflare credentials could come from a file. Fix: drop --env-file and inject CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID through the process environment."
    );
  }

  const tokenValue = operatorToken.pipe(
    Option.map(Redacted.value),
    blankToNone
  );

  const leaked = args.some(
    (arg) =>
      arg.includes(operatorTokenEnv) ||
      (Option.isSome(tokenValue) && arg.includes(tokenValue.value))
  );

  return leaked
    ? Option.some(
        `The arguments carry ${operatorTokenEnv}. It is read only from the environment, never from argv. Fix: remove it from the command line and inject it through the process environment.`
      )
    : Option.none();
};

export const authRefusal = (
  environment: Pick<GuardEnvironment, "accountId" | "apiToken">,
  pinned: string
): Option.Option<string> => {
  const account = blankToNone(environment.accountId);

  if (Option.isNone(account)) {
    return Option.some(
      `CLOUDFLARE_ACCOUNT_ID is not set. Cloudflare auth comes only from the environment, pinned to ${pinned}. Fix: inject CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN through the process environment.`
    );
  }

  if (!sameAccount(account.value, pinned)) {
    return Option.some(
      `CLOUDFLARE_ACCOUNT_ID is ${account.value}, but Ratcast is pinned to ${pinned}. Fix: export the credentials for the configured account.`
    );
  }

  return environment.apiToken
    ? Option.none()
    : Option.some(
        "CLOUDFLARE_API_TOKEN is not set. Cloudflare auth comes only from the environment. Fix: inject CLOUDFLARE_API_TOKEN through the process environment."
      );
};

export const ciRefusal = (
  command: string,
  ci: Option.Option<string>
): Option.Option<string> =>
  Option.exists(ci, (value) => value === "true")
    ? Option.none()
    : Option.some(
        `alchemy ${command} needs CI=true in the environment, and got ${Option.match(ci, { onNone: () => "no CI", onSome: (value) => `CI=${JSON.stringify(value)}` })}. CI=true keeps Alchemy from prompting and, with the Ratcast state layer, from creating or upgrading a state store. Fix: inject CI=true through the process environment; deploy and destroy then need --yes after you have read the plan.`
      );

export const decide = (
  args: readonly string[],
  environment: GuardEnvironment,
  files: GuardFiles,
  config: Deployment
): GuardDecision => {
  const [command = ""] = args;
  const ratcastProfile = config.profile;

  if (!guarded.has(command)) {
    return Decision.Refuse({
      message: `alchemy-guard runs only plan, deploy or destroy, not "${command}". Fix: call one of those through pnpm infra:<command>.`,
    });
  }

  const argv = argvRefusal(args, environment.operatorToken);

  if (Option.isSome(argv)) {
    return Decision.Refuse({ message: argv.value });
  }

  const flags = profileFlags(args);
  const fromEnv = blankToNone(environment.profile);

  if (flags.length > 1) {
    return Decision.Refuse({
      message: `alchemy ${command} got --profile ${flags.length} times. Fix: pass --profile ${ratcastProfile} once.`,
    });
  }

  const [flag] = flags;

  if (flag !== undefined && Option.isNone(flag)) {
    return Decision.Refuse({
      message: `alchemy ${command} got --profile with no name. Fix: pass --profile ${ratcastProfile}.`,
    });
  }

  if (
    flag !== undefined &&
    Option.isSome(flag) &&
    Option.isSome(fromEnv) &&
    flag.value !== fromEnv.value
  ) {
    return Decision.Refuse({
      message: `--profile ${flag.value} and ALCHEMY_PROFILE=${fromEnv.value} disagree. Fix: pass one profile, ${ratcastProfile}.`,
    });
  }

  const profile = flag ?? fromEnv;

  if (Option.isNone(profile)) {
    return Decision.Refuse({
      message: `alchemy ${command} needs an explicit Cloudflare profile, and none was given. Without one Alchemy reads ~/.alchemy/profiles/default, which could point at an unintended account. Fix: pass --profile ${ratcastProfile}.`,
    });
  }

  if (profile.value !== ratcastProfile) {
    return Decision.Refuse({
      message: `alchemy ${command} runs only with the profile "${ratcastProfile}", not "${profile.value}". Fix: pass --profile ${ratcastProfile}.`,
    });
  }

  if (files.savedCloudflareProfile) {
    return Decision.Refuse({
      message: `The "${ratcastProfile}" profile holds a saved Cloudflare credential. It must hold only the state-store binding, so environment auth is the only auth. Fix: remove the saved credential at profiles/${ratcastProfile}/cloudflare.json.`,
    });
  }

  if (files.dotEnv) {
    return Decision.Refuse({
      message:
        "A .env file sits next to the stack, and Alchemy loads it into config. Fix: delete it and inject values through the process environment.",
    });
  }

  const refusal = Option.orElse(
    authRefusal(environment, config.accountId),
    () => ciRefusal(command, environment.ci)
  );

  return Option.isSome(refusal)
    ? Decision.Refuse({ message: refusal.value })
    : Decision.Run({ args, profile: profile.value });
};

export const readEnvironment = Effect.gen(function* readGuardEnvironment() {
  const apiToken = yield* Config.option(
    Config.Redacted("CLOUDFLARE_API_TOKEN")
  );

  return {
    profile: yield* Config.option(Config.String("ALCHEMY_PROFILE")),
    accountId: yield* Config.option(Config.String("CLOUDFLARE_ACCOUNT_ID")),
    apiToken: Option.exists(
      apiToken,
      (token) => Redacted.value(token).trim() !== ""
    ),
    operatorToken: yield* Config.option(Config.Redacted(operatorTokenEnv)),
    ci: yield* Config.option(Config.String("CI")),
  } satisfies GuardEnvironment;
});

export const readFiles = Effect.fn("Ratcast.readGuardFiles")(
  function* readGuardFiles(profile: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const configuredRoot = yield* Config.option(Config.String("ALCHEMY_HOME"));
    const explicitRoot = blankToNone(configuredRoot);

    const root = Option.isSome(explicitRoot)
      ? explicitRoot.value
      : path.join(yield* Config.String("HOME"), ".alchemy");

    return {
      savedCloudflareProfile: yield* fs.exists(
        path.join(root, "profiles", profile, "cloudflare.json")
      ),
      dotEnv: yield* fs.exists(".env"),
    } satisfies GuardFiles;
  }
);

export const withoutOperatorToken = (
  environment: Readonly<Record<string, string | undefined>>
) => {
  const kept: Record<string, string> = {};

  for (const [name, value] of Object.entries(environment)) {
    if (value !== undefined && name !== operatorTokenEnv) {
      kept[name] = value;
    }
  }

  return kept;
};

const program = Effect.gen(function* alchemyGuard() {
  const config = yield* readDeployment();

  const decision = decide(
    process.argv.slice(2),
    yield* readEnvironment,
    yield* readFiles(config.profile).pipe(
      Effect.mapError(
        (cause) =>
          new GuardRefused({
            message:
              "The guard could not locate Alchemy's profiles: set HOME or ALCHEMY_HOME.",
            cause,
          })
      )
    ),
    config
  );

  const run = yield* Decision.$match(decision, {
    Refuse: ({ message }) => new GuardRefused({ message }),
    Run: ({ args, profile }) => Effect.succeed({ args, profile }),
  });

  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const code = yield* spawner.exitCode(
    ChildProcess.make("alchemy", [...run.args], {
      env: withoutOperatorToken(process.env),
      extendEnv: false,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    })
  );

  return code === 0
    ? yield* Effect.void
    : yield* new GuardRefused({ message: `alchemy exited ${code}` });
});

if (import.meta.main) {
  NodeRuntime.runMain(
    program.pipe(
      Effect.tapError((refused) => Console.error(refused.message)),
      Effect.provide(NodeServices.layer)
    ),
    { disableErrorReporting: true }
  );
}
