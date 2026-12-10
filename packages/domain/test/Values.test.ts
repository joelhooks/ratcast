import { it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { expect } from "vitest";

import { Episode, ShowSettings } from "../src/Podcast/Values.ts";
import {
  FeedMismatch,
  MediaUnverified,
  ObjectStoreUnavailable,
} from "../src/Publishing/PublishFailure.ts";
import {
  isTransient,
  nominalSchedule,
  productionRetry,
} from "../src/Publishing/PublishRetry.ts";
import { episode, settings } from "./fixtures.ts";

const isSettings = Schema.is(ShowSettings);

const isEpisode = Schema.is(Episode);

it("rejects text XML 1.0 cannot carry, and keeps tab, newline and non-ASCII", () => {
  const nul = String.fromCodePoint(0);
  const escape = String.fromCodePoint(27);
  const loneSurrogate = String.fromCodePoint(0xd8_00);

  for (const bad of [
    nul,
    escape,
    loneSurrogate,
    String.fromCodePoint(0xff_fe),
  ]) {
    expect(
      isEpisode({ ...episode, notes: `A${bad}B` }),
      JSON.stringify(bad)
    ).toBe(false);
    expect(isSettings({ ...settings, title: `A${bad}B` })).toBe(false);
  }

  expect(
    isEpisode({ ...episode, notes: "Line one\n\tLine two — ünïcødé 🐀" })
  ).toBe(true);
});

it("takes only Apple categories, with a subcategory of the chosen category", () => {
  expect(isSettings({ ...settings, category: "Technology" })).toBe(true);
  expect(isSettings({ ...settings, category: "Tech" })).toBe(false);
  expect(
    isSettings({ ...settings, category: "Arts", subcategory: "Design" })
  ).toBe(true);
  expect(
    isSettings({ ...settings, category: "Arts", subcategory: "Golf" })
  ).toBe(false);
  expect(
    isSettings({ ...settings, category: "Arts", subcategory: "Made Up" })
  ).toBe(false);
});

it("retries only an unavailable object store", () => {
  expect(isTransient(new ObjectStoreUnavailable({ message: "503" }))).toBe(
    true
  );
  expect(isTransient(new MediaUnverified({ key: "a", message: "gone" }))).toBe(
    false
  );
  expect(isTransient(new FeedMismatch({ generation: 1, message: "x" }))).toBe(
    false
  );
});

it.effect("the production retry budget is about five minutes", () =>
  Effect.gen(function* retryBudget() {
    const step = yield* Schedule.toStep(nominalSchedule(productionRetry));
    let total = 0;

    for (let attempt = 0; attempt < productionRetry.times; attempt += 1) {
      const [, delay] = yield* step(total, attempt);
      total += Duration.toMillis(delay);
    }

    expect(total).toBe(273_000);
    expect([total * 0.8, total * 1.2]).toEqual([218_400, 327_600]);
  })
);
