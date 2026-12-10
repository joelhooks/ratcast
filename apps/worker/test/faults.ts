#!/usr/bin/env node

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";

export class HarnessFailed extends Schema.TaggedError<
  HarnessFailed,
  { readonly brand: unique symbol }
>()("HarnessFailed", { message: Schema.String }) {}

const sentinel = "ratcastFault";

const workerRoot = new URL("..", import.meta.url).pathname;

const repoRoot = new URL("../../..", import.meta.url).pathname;

type Replacement = readonly [from: string, to: string];

const dollar = "$";

const domainIndex: readonly Replacement[] = [
  [
    "storage: state.storage,",
    `storage: state.storage,
    ratcastAbort: (reason) => state.storage.sync().pipe(Effect.andThen(state.abort(reason)), Effect.provideService(RuntimeContext, runtime)),`,
  ],
];

const domainObjects: readonly Replacement[] = [
  [
    "const { sent, kick } = yield* exclusively(commit(id, command, meta));",
    `const { sent, kick } = yield* exclusively(commit(id, command, meta));
        if (kick && String(meta.commandId).includes("fault-c3") && !(yield* state.storage.get("ratcastFault-c3"))) {
            yield* state.storage.put("ratcastFault-c3", "armed");
        }`,
  ],
  [
    "const drain = Effect.gen(function* () {\n        if (!(yield* acquire))\n            return;\n        yield* Effect.gen",
    `const drain = Effect.gen(function* () {
        if (!(yield* acquire))
            return;
        if (name === "outbox" && (yield* state.storage.get("ratcastFault-c3")) === "armed") {
            yield* state.storage.put("ratcastFault-c3", "fired");
            yield* state.ratcastAbort("ratcast S4: the outbox drain holds its lease");
        }
        yield* Effect.gen`,
  ],
  [
    `yield* state.storage.put(\`armed:${dollar}{name}\`, { commandId: meta.commandId, at });`,
    `yield* state.storage.put(\`armed:\${name}\`, { commandId: meta.commandId, at });
            if (String(name).includes("fault-c4") && !(yield* state.storage.get("ratcastFault-c4"))) {
                yield* state.storage.put("ratcastFault-c4", "fired");
                yield* state.ratcastAbort("ratcast S5: arming marker written, token and callback not yet");
            }`,
  ],
  [
    "const send = (id, command, meta) => Effect.gen(function* () {",
    `const send = (id, command, meta) => Effect.gen(function* () {
        const ratcastSend = /^commit:.*fault-commit|^exhausted:.*fault-exhaust/.test(String(meta.commandId)) ? String(meta.commandId).split(":")[0] : null;
        if (ratcastSend !== null && !(yield* state.storage.get("ratcastFault-" + ratcastSend))) {
            yield* state.storage.put("ratcastFault-" + ratcastSend, "fired");
            return yield* Effect.die(new Error("ratcast S12: injected " + ratcastSend + " send failure"));
        }`,
  ],
  [
    "state: () => reportDefects(currentMeta),",
    `ratcastProbe: () => reportDefects(Effect.gen(function* () {
            const entries = (map) => [...map.entries()].map(([key, value]) => [key, value]);
            return {
                c3: (yield* state.storage.get("ratcastFault-c3")) ?? null,
                c4: (yield* state.storage.get("ratcastFault-c4")) ?? null,
                commit: (yield* state.storage.get("ratcastFault-commit")) ?? null,
                exhausted: (yield* state.storage.get("ratcastFault-exhausted")) ?? null,
                lease: (yield* state.storage.get("outbox-lease")) ?? null,
                outbox: [...(yield* state.storage.list({ prefix: "outbox:" })).keys()],
                armed: entries(yield* state.storage.list({ prefix: "armed:" })),
                scheduled: entries(yield* state.storage.list({ prefix: "scheduled:" })),
            };
        })),
        ratcastLedger: () => reportDefects(Effect.gen(function* () {
            return [...(yield* state.storage.list()).entries()];
        })),
        state: () => reportDefects(currentMeta),`,
  ],
];

const workflowEngine: readonly Replacement[] = [
  [
    'if (result._tag === "Complete") {\n                yield* execution.query',
    `if (result._tag === "Complete") {
                if (key === "feed/1" && String(execution.executionId).includes("fault-c5") && result.exit._tag === "Success") {
                    yield* execution.ratcastAbortOnce();
                }
                yield* execution.query`,
  ],
  [
    "executionId: row.execution_id,\n                query,",
    `executionId: row.execution_id,
                ratcastAbortOnce: () => Effect.gen(function* () {
                    if (yield* state.storage.get("ratcastFault-c5")) return;
                    yield* state.storage.put("ratcastFault-c5", "fired");
                    yield* state.storage.sync();
                    yield* state.abort("ratcast S6: feed put done, journal row not written");
                }).pipe(Effect.provide(context)),
                query,`,
  ],
];

const applyAll = (
  file: string,
  original: string,
  replacements: readonly Replacement[]
) =>
  Effect.gen(function* applying() {
    if (original.includes(sentinel)) {
      return yield* new HarnessFailed({
        message: `${file} is already patched; a killed run left it behind. Run pnpm install --offline --force, then retry.`,
      });
    }

    let text = original;

    for (const [from, to] of replacements) {
      if (text.split(from).length !== 2) {
        return yield* new HarnessFailed({
          message: `${file} must hold exactly one seam ${JSON.stringify(from.slice(0, 60))}; the pinned package changed.`,
        });
      }

      text = text.replace(from, () => to);
    }

    return text;
  });

const patch = (file: string, replacements: readonly Replacement[]) =>
  Effect.gen(function* patching() {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const target = yield* fs.realPath(
      path.join(workerRoot, "node_modules", file)
    );

    const store = path.join(repoRoot, "node_modules", ".pnpm") + path.sep;

    if (!target.startsWith(store)) {
      return yield* new HarnessFailed({
        message: `${target} is outside this checkout's node_modules/.pnpm; refusing to patch it.`,
      });
    }

    const swap = (value: string) =>
      Effect.gen(function* swapping() {
        const staged = `${target}.ratcast-${process.pid}`;

        yield* fs.writeFileString(staged, value, { flag: "wx" });
        yield* fs.rename(staged, target);
      });

    const original = yield* fs.readFileString(target);
    const patched = yield* applyAll(file, original, replacements);

    return yield* Effect.acquireRelease(swap(patched), () =>
      swap(original).pipe(Effect.orDie)
    );
  });

const lock = Effect.gen(function* lock() {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(workerRoot, ".ratcast-faults.lock");

  yield* Effect.acquireRelease(
    fs.makeDirectory(directory).pipe(
      Effect.tapError(Effect.logError),
      Effect.mapError(
        () =>
          new HarnessFailed({
            message: `${directory} exists: another fault run is active, or a killed run left it. Remove it once no run is active.`,
          })
      )
    ),
    () => fs.remove(directory).pipe(Effect.ignore)
  );
});

const program = Effect.gen(function* faultRun() {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  yield* lock;
  yield* patch("@alchemy.run/domain/lib/Cloudflare/index.js", domainIndex);
  yield* patch("@alchemy.run/domain/lib/DurableObjects.js", domainObjects);
  yield* patch("alchemy/lib/Workers/DurableObjectEngine.js", workflowEngine);

  const code = yield* spawner.exitCode(
    ChildProcess.make(
      `${workerRoot}node_modules/.bin/vitest`,
      ["run", ...process.argv.slice(2)],
      {
        cwd: workerRoot,
        env: { RATCAST_FAULTS: "1" },
        extendEnv: true,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      }
    )
  );

  return code === 0
    ? yield* Effect.void
    : yield* new HarnessFailed({ message: `vitest exited ${code}` });
}).pipe(Effect.scoped);

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)));
