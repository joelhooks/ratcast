import { expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import { readDeployment } from "../../../deploy/config.ts";
import example from "../../../deploy/example.config.ts";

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
