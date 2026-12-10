import { it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Schema from "effect/Schema";
import { expect } from "vitest";

import { ByteRange, byteRange, contentRange } from "../src/Range.ts";
import type { ByteRangeCase } from "../src/Range.ts";

const Size = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5000 }));

const Bound = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6000 }));

const inside = (range: ByteRangeCase, size: number) =>
  ByteRange.$match(range, {
    Part: ({ offset, length }) =>
      offset >= 0 && length > 0 && offset + length <= size,
    Unsatisfiable: () => true,
    Whole: () => true,
  });

it.prop(
  "every answered range lies inside the object",
  {
    size: Arbitrary.schema(Size),
    first: Arbitrary.schema(Schema.NullOr(Bound)),
    last: Arbitrary.schema(Schema.NullOr(Bound)),
  },
  ({ size, first, last }) =>
    inside(byteRange(`bytes=${first ?? ""}-${last ?? ""}`, size), size)
);

it.prop(
  "an open-ended range from a byte inside the object runs to its end",
  { size: Arbitrary.schema(Size), first: Arbitrary.schema(Bound) },
  ({ size, first }) => {
    const range = byteRange(`bytes=${first}-`, size);

    return first < size
      ? contentRange(range, size) === `bytes ${first}-${size - 1}/${size}`
      : ByteRange.$is("Unsatisfiable")(range);
  }
);

it("answers suffix, explicit, malformed and unsatisfiable ranges", () => {
  expect(contentRange(byteRange("bytes=-100", 1000), 1000)).toBe(
    "bytes 900-999/1000"
  );
  expect(contentRange(byteRange("bytes=0-1023", 1000), 1000)).toBe(
    "bytes 0-999/1000"
  );
  expect(byteRange("bytes=1000-", 1000)).toEqual(
    ByteRange.Unsatisfiable({ size: 1000 })
  );
  expect(byteRange("bytes=5-2", 1000)).toEqual(
    ByteRange.Unsatisfiable({ size: 1000 })
  );
  expect(byteRange("bytes=0-1,5-6", 1000)).toEqual(
    ByteRange.Whole({ size: 1000 })
  );
  expect(byteRange(undefined, 1000)).toEqual(ByteRange.Whole({ size: 1000 }));
});
