import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { expect, test } from "vitest";

import { bearerMatches } from "../src/OperatorToken.ts";

test("a grant-shaped configured operator token fails closed", () => {
  const grant = `rcg_${"0".repeat(64)}`;

  expect(
    bearerMatches(Option.some(Redacted.make(grant)), `Bearer ${grant}`)
  ).toBe(false);
});

const token = Option.some(Redacted.make("synthetic-test-token"));

test("a bearer token of any length is compared without throwing", () => {
  expect(bearerMatches(token, "Bearer synthetic-test-token")).toBe(true);

  for (const wrong of [
    "Bearer x",
    "Bearer synthetic-test-token-but-longer",
    "Bearer synthetic-test-tokem",
    "synthetic-test-token",
    "",
  ]) {
    expect(bearerMatches(token, wrong), wrong).toBe(false);
  }

  expect(bearerMatches(token)).toBe(false);
  expect(bearerMatches(Option.none(), "Bearer synthetic-test-token")).toBe(
    false
  );
  expect(bearerMatches(Option.some(Redacted.make("")), "Bearer ")).toBe(false);
});
