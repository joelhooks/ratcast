import * as Data from "effect/Data";

export type ByteRangeCase = Data.TaggedEnum<{
  Whole: { readonly size: number };
  Part: { readonly offset: number; readonly length: number };
  Unsatisfiable: { readonly size: number };
}>;

export const ByteRange = Data.taggedEnum<ByteRangeCase>();

const single = /^bytes=(?<start>\d*)-(?<end>\d*)$/u;

const part = (offset: number, last: number) =>
  ByteRange.Part({ offset, length: last - offset + 1 });

const suffix = (count: number, size: number) =>
  count === 0 || size === 0
    ? ByteRange.Unsatisfiable({ size })
    : part(Math.max(0, size - count), size - 1);

const bounded = (first: number, last: number | null, size: number) => {
  if (first >= size || (last !== null && last < first)) {
    return ByteRange.Unsatisfiable({ size });
  }

  return part(first, Math.min(last ?? size - 1, size - 1));
};

export const byteRange = (
  header: string | undefined,
  size: number
): ByteRangeCase => {
  const groups =
    header === undefined ? undefined : single.exec(header.trim())?.groups;

  const start = groups?.start ?? "";
  const end = groups?.end ?? "";

  if (groups === undefined || (start === "" && end === "")) {
    return ByteRange.Whole({ size });
  }

  if (start === "") {
    return suffix(Number(end), size);
  }

  return bounded(Number(start), end === "" ? null : Number(end), size);
};

export const contentRange = (range: ByteRangeCase, size: number) =>
  ByteRange.$match(range, {
    Part: ({ offset, length }) =>
      `bytes ${offset}-${offset + length - 1}/${size}`,
    Unsatisfiable: () => `bytes */${size}`,
    Whole: () => `bytes 0-${size - 1}/${size}`,
  });
