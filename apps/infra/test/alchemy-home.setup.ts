import { NodeServices } from "@effect/platform-node";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { afterAll } from "vitest";

const inNode = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem>) =>
  Effect.runPromise(effect.pipe(Effect.provide(NodeServices.layer)));

const home = await inNode(
  FileSystem.FileSystem.use((fs) =>
    fs.makeTempDirectory({ prefix: "ratcast-alchemy-home-" })
  )
);

process.env.ALCHEMY_HOME = home;

afterAll(() =>
  inNode(
    FileSystem.FileSystem.use((fs) => fs.remove(home, { recursive: true }))
  )
);
