import { expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { DeploymentSchema, readDeployment } from "../../../deploy/config.ts";
import example from "../../../deploy/example.config.ts";

it("accepts apex and nested hostnames, not URLs, IP literals, or wildcards", () => {
  const valid = Schema.is(DeploymentSchema);
  expect(valid(example)).toBe(true);

  for (const domain of ["example.test", "podcasts.example.test"]) {
    expect(valid({ ...example, domain })).toBe(true);
  }

  for (const domain of [
    "https://example.test",
    "*.example.test",
    "example.test/path",
    "example.test:443",
    "example..test",
    "127.0.0.1",
    "-example.test",
    "localhost",
  ]) {
    expect(valid({ ...example, domain })).toBe(false);
  }
});

it("validates the show page options and keeps redirect hosts distinct from the apex", () => {
  const valid = Schema.is(DeploymentSchema);

  const options = {
    ...example,
    domain: "example.test",
    redirectHosts: ["www.example.test", "old.example.test"],
    homeShow: "demo-show",
    listenLinks: [{ label: "Listen", url: "https://listen.example.test" }],
    appleId: "42",
  };

  expect(valid(options)).toBe(true);
  expect(valid({ ...example, redirectHosts: [] })).toBe(true);
  expect(valid({ ...example, redirectHosts: options.redirectHosts })).toBe(
    false
  );
  expect(valid({ ...options, redirectHosts: ["EXAMPLE.TEST"] })).toBe(false);
  expect(
    valid({
      ...options,
      redirectHosts: ["www.example.test", "WWW.example.test"],
    })
  ).toBe(false);
  expect(
    valid({ ...options, redirectHosts: ["https://www.example.test"] })
  ).toBe(false);
  expect(valid({ ...options, homeShow: "Bad/slug" })).toBe(false);
  expect(valid({ ...options, appleId: "id42" })).toBe(false);
  expect(
    valid({
      ...options,
      listenLinks: [{ label: "Unsafe", url: "http://listen.example.test" }],
    })
  ).toBe(false);
});

const load = (name: string) =>
  readDeployment().pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown({ RATCAST_DEPLOY_CONFIG: name })
    )
  );

it.effect(
  "validates an explicitly selected deployment config and reports a missing file",
  () =>
    Effect.gen(function* configBoundary() {
      expect(yield* load("example")).toEqual(example);
      const missing = yield* load("not-present").pipe(Effect.result);
      expect(Result.isFailure(missing) && missing.failure.message).toContain(
        "deploy/not-present.config.ts"
      );
      const invalid = yield* load("../not-a-config").pipe(Effect.result);
      expect(Result.isFailure(invalid) && invalid.failure.message).toContain(
        "RATCAST_DEPLOY_CONFIG"
      );
    })
);
