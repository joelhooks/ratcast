import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { operatorTokenName } from "@ratcast/worker/OperatorToken";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import example from "../../../deploy/example.config.ts";
import type { GuardEnvironment, GuardFiles } from "../src/alchemy-guard.ts";
import {
  Decision,
  decide as decideWithConfig,
  operatorTokenEnv,
  withoutOperatorToken,
} from "../src/alchemy-guard.ts";

const decide = (
  ...args: Parameters<typeof decideWithConfig> extends [
    infer A,
    infer B,
    infer C,
    ...(readonly unknown[]),
  ]
    ? [A, B, C]
    : never
) => decideWithConfig(...args, example);

const guardScript = new URL("../src/alchemy-guard.ts", import.meta.url)
  .pathname;

const refused = Decision.$is("Refuse");

const foreignAccount = "1".repeat(32);

const tokenValue = "sentinel-guard-operator-token-8c41";

const cleared: GuardEnvironment = {
  profile: Option.none(),
  accountId: Option.some(example.accountId),
  apiToken: true,
  operatorToken: Option.some(Redacted.make(tokenValue)),
  ci: Option.some("true"),
};

const clean: GuardFiles = { savedCloudflareProfile: false, dotEnv: false };

const message = (decision: ReturnType<typeof decide>) =>
  Decision.$match(decision, {
    Refuse: ({ message: text }) => text,
    Run: () => "",
  });

const manifest = new URL("../package.json", import.meta.url).pathname;

const Scripts = Schema.fromJsonString(
  Schema.Struct({
    scripts: Schema.Struct({
      plan: Schema.String,
      deploy: Schema.String,
      destroy: Schema.String,
      "operator-secret": Schema.String,
    }),
  })
);

it.effect("plan, deploy and destroy only run through the guard", () =>
  Effect.gen(function* scriptsGoThroughGuard() {
    const fs = yield* FileSystem.FileSystem;

    const { scripts } = yield* Schema.decodeEffect(Scripts)(
      yield* fs.readFileString(manifest)
    );

    expect(scripts).toEqual({
      plan: "node src/alchemy-guard.ts plan",
      deploy: "node src/alchemy-guard.ts deploy",
      destroy: "node src/alchemy-guard.ts destroy",
      "operator-secret": "node src/operator-secret.ts",
    });
  }).pipe(Effect.provide(NodeServices.layer))
);

it("accepts exactly the profile ratcast and refuses every other name", () => {
  for (const command of ["plan", "deploy", "destroy"]) {
    expect(
      decide([command, "--profile", "ratcast"], cleared, clean),
      command
    ).toEqual(
      Decision.Run({
        args: [command, "--profile", "ratcast"],
        profile: "ratcast",
      })
    );
    expect(refused(decide([command], cleared, clean)), command).toBe(true);
    expect(message(decide([command], cleared, clean))).toContain(
      "needs an explicit Cloudflare profile"
    );
  }

  expect(decide(["plan", "--profile=ratcast"], cleared, clean)._tag).toBe(
    "Run"
  );
  expect(
    decide(["plan"], { ...cleared, profile: Option.some("ratcast") }, clean)
      ._tag
  ).toBe("Run");

  for (const name of [
    "default",
    "Ratcast",
    "ratcast-staging",
    "secrets",
    "../ratcast",
  ]) {
    expect(
      refused(decide(["deploy", "--profile", name], cleared, clean)),
      name
    ).toBe(true);
    expect(
      refused(
        decide(["deploy"], { ...cleared, profile: Option.some(name) }, clean)
      ),
      name
    ).toBe(true);
  }

  expect(refused(decide(["dev", "--profile", "ratcast"], cleared, clean))).toBe(
    true
  );
});

it("refuses --profile given twice, an empty --profile, and a --profile that disagrees with ALCHEMY_PROFILE", () => {
  for (const args of [
    ["deploy", "--profile", "ratcast", "--profile", "ratcast"],
    ["deploy", "--profile=ratcast", "--profile", "ratcast"],
    ["deploy", "--profile", "ratcast", "--profile=default"],
  ]) {
    expect(message(decide(args, cleared, clean)), args.join(" ")).toContain(
      "times"
    );
  }

  expect(message(decide(["deploy", "--profile"], cleared, clean))).toContain(
    "no name"
  );
  expect(message(decide(["deploy", "--profile="], cleared, clean))).toContain(
    "no name"
  );
  expect(
    message(
      decide(
        ["deploy", "--profile", "ratcast"],
        { ...cleared, profile: Option.some("default") },
        clean
      )
    )
  ).toContain("disagree");
  expect(
    decide(
      ["deploy", "--profile", "ratcast"],
      { ...cleared, profile: Option.some("ratcast") },
      clean
    )._tag
  ).toBe("Run");
});

it("takes Cloudflare auth only from the environment, pinned to the Ratcast account", () => {
  const args = ["deploy", "--profile", "ratcast"];

  expect(
    message(decide(args, { ...cleared, accountId: Option.none() }, clean))
  ).toContain("CLOUDFLARE_ACCOUNT_ID is not set");
  expect(
    message(decide(args, { ...cleared, accountId: Option.some(" ") }, clean))
  ).toContain("CLOUDFLARE_ACCOUNT_ID is not set");
  expect(
    message(
      decide(
        args,
        { ...cleared, accountId: Option.some(foreignAccount) },
        clean
      )
    )
  ).toContain(`pinned to ${example.accountId}`);
  expect(
    message(decide(args, { ...cleared, apiToken: false }, clean))
  ).toContain("CLOUDFLARE_API_TOKEN is not set");
  expect(
    message(decide(args, cleared, { ...clean, savedCloudflareProfile: true }))
  ).toContain("saved Cloudflare credential");
  expect(message(decide(args, cleared, { ...clean, dotEnv: true }))).toContain(
    ".env"
  );
  expect(
    message(decide([...args, "--env-file", "prod.env"], cleared, clean))
  ).toContain("--env-file");
  expect(
    message(decide([...args, "--env-file=prod.env"], cleared, clean))
  ).toContain("--env-file");
  expect(
    decide(
      args,
      { ...cleared, accountId: Option.some(example.accountId.toUpperCase()) },
      clean
    )._tag
  ).toBe("Run");
});

it("plan, deploy and destroy run only with CI=true, so Alchemy never bootstraps a state store", () => {
  for (const command of ["plan", "deploy", "destroy"]) {
    const args = [command, "--profile", "ratcast", "--stage", "prod"];

    for (const ci of [
      Option.none(),
      Option.some(""),
      Option.some("1"),
      Option.some("yes"),
      Option.some("TRUE"),
      Option.some("false"),
      Option.some(" true"),
    ]) {
      const label = `${command} ${Option.getOrElse(ci, () => "<unset>")}`;

      expect(message(decide(args, { ...cleared, ci }, clean)), label).toContain(
        "needs CI=true"
      );
    }

    expect(decide([...args, "--yes"], cleared, clean)._tag, command).toBe(
      "Run"
    );
  }
});

it("never takes the operator token from argv, and keeps it out of Alchemy's environment", () => {
  expect(operatorTokenEnv).toBe(operatorTokenName);

  for (const extra of [
    [`--set`, `${operatorTokenEnv}=x`],
    [`--var=${tokenValue}`],
    [tokenValue],
  ]) {
    const decision = decide(
      ["deploy", "--profile", "ratcast", ...extra],
      cleared,
      clean
    );

    expect(message(decision), extra.join(" ")).toContain("never from argv");
    expect(message(decision)).not.toContain(tokenValue);
  }

  expect(
    decide(
      ["deploy", "--profile", "ratcast", "--stage", "prod"],
      { ...cleared, operatorToken: Option.some(Redacted.make("")) },
      clean
    )._tag
  ).toBe("Run");
  expect(
    withoutOperatorToken({
      PATH: "/bin",
      [operatorTokenEnv]: tokenValue,
      CLOUDFLARE_ACCOUNT_ID: example.accountId,
    })
  ).toEqual({ PATH: "/bin", CLOUDFLARE_ACCOUNT_ID: example.accountId });
});

const guardSandbox = Effect.gen(function* makeSandbox() {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const root = yield* fs.makeTempDirectoryScoped({
    prefix: "ratcast-guard-",
  });

  const home = `${root}/home`;
  const alchemyHome = `${root}/alchemy`;
  const bin = `${root}/bin`;
  const work = `${root}/work`;
  const started = `${root}/alchemy-started`;
  const environment = `${root}/alchemy-env`;

  for (const directory of [
    home,
    bin,
    work,
    `${alchemyHome}/profiles/ratcast`,
  ]) {
    yield* fs.makeDirectory(directory, { recursive: true });
  }

  yield* fs.writeFileString(
    `${bin}/alchemy`,
    `#!/bin/sh\necho "$@" >> '${started}'\nexport -p > '${environment}'\n`
  );
  yield* fs.chmod(`${bin}/alchemy`, 0o755);

  const auth = {
    ALCHEMY_HOME: alchemyHome,
    CLOUDFLARE_ACCOUNT_ID: example.accountId,
    CLOUDFLARE_API_TOKEN: "not-a-real-cloudflare-token",
    CI: "true",
  };

  const run = (
    args: readonly string[],
    env: Record<string, string> = {},
    cwd = work
  ) =>
    Effect.gen(function* runGuard() {
      const handle = yield* spawner.spawn(
        ChildProcess.make(process.execPath, [guardScript, ...args], {
          cwd,
          env: {
            HOME: home,
            PATH: bin,
            RATCAST_DEPLOY_CONFIG: "example",
            ...env,
          },
          extendEnv: false,
        })
      );

      const [stderr, code] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(handle.stderr)), handle.exitCode],
        { concurrency: "unbounded" }
      );

      return { stderr, code };
    });

  const read = (file: string) =>
    fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""));

  return {
    alchemyHome,
    alchemyRuns: read(started),
    alchemyEnvironment: read(environment),
    auth,
    home,
    root,
    run,
  };
});

it.effect(
  "with no profile, the guard exits non-zero before Alchemy starts or reads any profile",
  () =>
    Effect.gen(function* guardProcess() {
      const fs = yield* FileSystem.FileSystem;
      const sandbox = yield* guardSandbox;

      for (const command of ["plan", "deploy", "destroy"]) {
        const { stderr, code } = yield* sandbox.run([
          command,
          "--stage",
          "prod",
        ]);

        expect(code, command).not.toBe(0);
        expect(stderr, command).toContain(
          "needs an explicit Cloudflare profile"
        );
        expect(yield* fs.readDirectory(sandbox.home), command).toEqual([]);
      }

      expect(yield* sandbox.alchemyRuns).toBe("");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
);

it.effect(
  "a wrong profile, a foreign account, a saved Cloudflare credential, a .env file or a missing CI=true stops the guard before Alchemy starts",
  () =>
    Effect.gen(function* guardRefusals() {
      const fs = yield* FileSystem.FileSystem;
      const sandbox = yield* guardSandbox;

      const other = yield* sandbox.run(
        ["deploy", "--profile", "default", "--stage", "prod"],
        sandbox.auth
      );

      expect(other.code).not.toBe(0);
      expect(other.stderr).toContain('only with the profile "ratcast"');

      const foreign = yield* sandbox.run(
        ["deploy", "--profile", "ratcast", "--stage", "prod"],
        { ...sandbox.auth, CLOUDFLARE_ACCOUNT_ID: foreignAccount }
      );

      expect(foreign.code).not.toBe(0);
      expect(foreign.stderr).toContain(`pinned to ${example.accountId}`);

      yield* fs.writeFileString(
        `${sandbox.alchemyHome}/profiles/ratcast/cloudflare.json`,
        "{}"
      );

      const saved = yield* sandbox.run(
        ["plan", "--profile", "ratcast", "--stage", "prod"],
        sandbox.auth
      );

      expect(saved.code).not.toBe(0);
      expect(saved.stderr).toContain("saved Cloudflare credential");

      yield* fs.remove(
        `${sandbox.alchemyHome}/profiles/ratcast/cloudflare.json`
      );

      const dotEnvDirectory = `${sandbox.root}/with-dotenv`;

      yield* fs.makeDirectory(dotEnvDirectory);
      yield* fs.writeFileString(`${dotEnvDirectory}/.env`, "STAGE=prod\n");

      const dotEnv = yield* sandbox.run(
        ["destroy", "--profile", "ratcast", "--stage", "prod"],
        sandbox.auth,
        dotEnvDirectory
      );

      expect(dotEnv.code).not.toBe(0);
      expect(dotEnv.stderr).toContain(".env");

      const { CI: _ci, ...withoutCi } = sandbox.auth;

      const notCi = yield* sandbox.run(
        ["deploy", "--profile", "ratcast", "--stage", "prod", "--yes"],
        withoutCi
      );

      expect(notCi.code).not.toBe(0);
      expect(notCi.stderr).toContain("needs CI=true");

      expect(yield* sandbox.alchemyRuns).toBe("");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
);

it.effect(
  "with the ratcast profile and the pinned account in the environment, Alchemy starts without the operator token",
  () =>
    Effect.gen(function* guardRuns() {
      const sandbox = yield* guardSandbox;

      const leaked = yield* sandbox.run(
        ["deploy", "--profile", "ratcast", "--stage", "prod", tokenValue],
        { ...sandbox.auth, [operatorTokenEnv]: tokenValue }
      );

      expect(leaked.code).not.toBe(0);
      expect(leaked.stderr).toContain("never from argv");
      expect(leaked.stderr).not.toContain(tokenValue);
      expect(yield* sandbox.alchemyRuns).toBe("");

      const allowed = yield* sandbox.run(
        ["deploy", "--profile", "ratcast", "--stage", "prod"],
        { ...sandbox.auth, [operatorTokenEnv]: tokenValue }
      );

      expect(allowed.code).toBe(0);
      expect(yield* sandbox.alchemyRuns).toBe(
        "deploy --profile ratcast --stage prod\n"
      );

      const environment = yield* sandbox.alchemyEnvironment;

      expect(environment).toContain(example.accountId);
      expect(environment).toContain("CLOUDFLARE_API_TOKEN");
      expect(environment).toMatch(/CI=["']?true/u);
      expect(environment).not.toContain(operatorTokenEnv);
      expect(environment).not.toContain(tokenValue);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
);
