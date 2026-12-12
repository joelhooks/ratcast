import { it } from "@effect/vitest";
import type { Library } from "@ratcast/reader/Types";
import * as Effect from "effect/Effect";
import { expect } from "vitest";

import { ReaderCode, readerCodeFrom } from "../src/ReaderCode.ts";
import type { WorkerLoaderBinding } from "../src/ReaderSandbox.ts";

const origin = "https://pod.example.test";

const library: Library = {
  title: "Studio Hour",
  author: "The host",
  generation: 7,
  cover: `${origin}/media/studio/cover.png`,
  rss: `${origin}/shows/studio/feed.xml`,
  origin,
  language: "en",
  pages: [],
};

const rateLimit = (quota: number) => {
  const counts = new Map<string, number>();

  const limit = ({ key }: { readonly key: string }) => {
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);

    return Promise.resolve({ success: count <= quota });
  };

  return { counts, limit };
};

const unavailableLoader = () => {
  const attempts: Parameters<WorkerLoaderBinding["load"]>[0][] = [];

  const load: WorkerLoaderBinding["load"] = (options) => {
    attempts.push(options);
    throw new Error("Worker startup failed");
  };

  return { attempts, load };
};

const bindings = (client = 1, global = 1) => ({
  RATCAST_CODE_MODE: "true",
  RATCAST_CODE_LOADER: unavailableLoader(),
  RATCAST_CODE_CLIENT: rateLimit(client),
  RATCAST_CODE_GLOBAL: rateLimit(global),
});

it.effect("execution requires explicit opt-in and every binding", () =>
  Effect.gen(function* optIn() {
    expect(yield* ReaderCode).toBeUndefined();
    expect(readerCodeFrom()).toBeUndefined();

    const {
      RATCAST_CODE_LOADER,
      RATCAST_CODE_CLIENT,
      RATCAST_CODE_GLOBAL,
      RATCAST_CODE_MODE,
    } = bindings();

    expect(
      readerCodeFrom({
        RATCAST_CODE_LOADER,
        RATCAST_CODE_CLIENT,
        RATCAST_CODE_GLOBAL,
      })
    ).toBeUndefined();
    expect(
      readerCodeFrom({
        RATCAST_CODE_MODE,
        RATCAST_CODE_CLIENT,
        RATCAST_CODE_GLOBAL,
      })
    ).toBeUndefined();
    expect(
      readerCodeFrom({
        RATCAST_CODE_MODE,
        RATCAST_CODE_LOADER,
        RATCAST_CODE_GLOBAL,
      })
    ).toBeUndefined();
    expect(
      readerCodeFrom({
        RATCAST_CODE_MODE,
        RATCAST_CODE_LOADER,
        RATCAST_CODE_CLIENT,
      })
    ).toBeUndefined();
  })
);

it.effect("invalid programs never consume rate limits or start workers", () =>
  Effect.gen(function* invalid() {
    const env = bindings();
    const executor = yield* Effect.fromNullishOr(readerCodeFrom(env));

    for (const input of [
      null,
      {},
      { code: "" },
      { code: 1 },
      { code: "x".repeat(8193) },
      { code: "return 1", extra: true },
    ]) {
      expect(yield* Effect.result(executor.call(library, input))).toMatchObject(
        { failure: "Expected a code string of 1 to 8192 characters." }
      );
    }

    expect(env.RATCAST_CODE_CLIENT.counts.size).toBe(0);
    expect(env.RATCAST_CODE_GLOBAL.counts.size).toBe(0);
    expect(env.RATCAST_CODE_LOADER.attempts).toHaveLength(0);
  })
);

it.effect("both quotas must admit a program before a worker starts", () =>
  Effect.gen(function* limited() {
    for (const client of [1, 0]) {
      const env = bindings(client, 1 - client);
      const executor = yield* Effect.fromNullishOr(readerCodeFrom(env));

      expect(
        yield* Effect.result(
          executor.call(library, { code: "return 1" }, "sample")
        )
      ).toMatchObject({ failure: "Code mode rate limit exceeded." });
      expect(env.RATCAST_CODE_CLIENT.counts.get("sample")).toBe(1);
      expect(env.RATCAST_CODE_GLOBAL.counts.size).toBe(client);
      expect(env.RATCAST_CODE_LOADER.attempts).toHaveLength(0);
    }
  })
);

it.effect(
  "execution uses a bounded Dynamic Worker without network access",
  () =>
    Effect.gen(function* bounded() {
      const env = bindings();
      const executor = yield* Effect.fromNullishOr(readerCodeFrom(env));

      expect(executor.tool.name).toBe("execute");
      expect(executor.tool.description).toContain("listPages");
      expect(
        yield* Effect.result(executor.call(library, { code: "return 1" }))
      ).toMatchObject({
        failure: "The sandbox could not complete the program",
      });
      expect(env.RATCAST_CODE_CLIENT.counts.get("unknown")).toBe(1);
      expect(env.RATCAST_CODE_GLOBAL.counts.get("all")).toBe(1);
      expect(env.RATCAST_CODE_LOADER.attempts).toMatchObject([
        {
          globalOutbound: null,
          limits: { cpuMs: 100, subRequests: 5 },
        },
      ]);
    })
);
