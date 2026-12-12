import { expect, it } from "@effect/vitest";

import { pairCaptions } from "../src/client/Captions.ts";

const caption = (startTime: number, endTime: number, text: string) => ({
  startTime,
  endTime,
  text,
  line: "auto" as const,
  position: "auto" as const,
  align: "center" as const,
  size: 100,
  vertical: "" as const,
  region: null,
});

it("pairs a fleeting reply once without changing the source cues", () => {
  const first = Object.freeze(caption(1, 2.08, "A thought."));
  const second = Object.freeze(caption(2.12, 2.24, "Sure."));
  const third = Object.freeze(caption(2.28, 3.56, "Another thought."));
  expect(pairCaptions([first, second, third])).toEqual([[first, second]]);
  expect(pairCaptions([second, third])).toEqual([[second, third]]);
});

it("keeps pauses, overlaps, formatting and longer statements separate", () => {
  const first = caption(1, 2, "One line.");
  const flash = caption(2.04, 2.4, "Right.");

  for (const next of [
    { ...flash, startTime: 1.98 },
    { ...flash, startTime: 2.2 },
    { ...flash, text: "Already\nwrapped." },
    { ...flash, text: "<v Speaker>Right." },
    { ...flash, text: "a".repeat(43) },
    { ...flash, line: 1 },
    { ...flash, endTime: 3.4 },
  ]) {
    expect(pairCaptions([first, next])).toEqual([]);
  }

  expect(pairCaptions([caption(0, 2, "Longer."), flash])).toEqual([]);
});
