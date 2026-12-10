import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import example from "../../../deploy/example.config.ts";
import { offlinePlan, sentinel, statsSentinel } from "./offline-plan.ts";

it.effect(
  "a live plan and apply keep the operator token out of the rendered plan and the state Alchemy writes",
  () =>
    Effect.gen(function* livePlan() {
      const { rendered, written } = yield* offlinePlan(example, false, true);

      expect(rendered).toContain("Ratcast");
      expect(written).toContain("ratcast-private");
      expect(rendered).not.toContain(sentinel);
      expect(written).not.toContain(sentinel);
      expect(rendered).not.toContain(statsSentinel);
      expect(written).not.toContain(statsSentinel);
    })
);

it.effect(
  "control: in local dev the Worker binds the token, and the same harness finds it in the state",
  () =>
    Effect.gen(function* devPlan() {
      const { rendered, written } = yield* offlinePlan(example, true, true);

      expect(rendered).not.toContain(sentinel);
      expect(written).toContain(sentinel);
      expect(written).toContain("synthetic-local-stats-key");
      expect(rendered).not.toContain(statsSentinel);
      expect(written).not.toContain(statsSentinel);
    })
);
