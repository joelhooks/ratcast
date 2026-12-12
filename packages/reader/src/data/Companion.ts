import { MediaKey, WebLink } from "@ratcast/domain/Podcast/Values";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { VideoBinding } from "../Video.ts";

const label = Schema.NonEmptyString;

const start = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

const Passage = Schema.Struct({ start, text: label });

const Interest = Schema.Struct({
  title: label,
  question: label,
  start,
  quote: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});

const Reference = Schema.Struct({
  title: label,
  context: label,
  url: WebLink,
  start,
});

const Chapter = Schema.Struct({ start, title: label });

const decodeImage = Schema.decodeOption(Schema.Uint8ArrayFromBase64);

const webp = "data:image/webp;base64,";

const isPortrait = (data: string) => {
  if (!data.startsWith(webp) || data.length > 65_536) {
    return false;
  }

  const decoded = decodeImage(data.slice(webp.length));

  if (Option.isNone(decoded) || decoded.value.length < 32) {
    return false;
  }

  const bytes = decoded.value;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = view.getUint32(16, true);

  return (
    view.getUint32(0) === 0x52_49_46_46 &&
    view.getUint32(4, true) === bytes.length - 8 &&
    view.getUint32(8) === 0x57_45_42_50 &&
    view.getUint32(12) === 0x56_50_38_20 &&
    size + (size % 2) === bytes.length - 20 &&
    view.getUint16(23) === 0x9d_01 &&
    view.getUint8(25) === 0x2a &&
    view.getUint16(26, true) === 192 &&
    view.getUint16(28, true) === 192
  );
};

const Notes = Schema.Struct({
  id: label,
  guid: label,
  audio: WebLink,
  chaptersKey: MediaKey,
  vttKey: MediaKey,
  guest: label,
  thumbnail: Schema.optionalKey(
    Schema.String.check(Schema.makeFilter(isPortrait))
  ),
  role: label,
  summary: label,
  interests: Schema.Array(Interest),
  references: Schema.Array(Reference),
  chapters: Schema.NonEmptyArray(Chapter),
  transcript: Schema.NonEmptyArray(Passage),
  quotes: Schema.Array(Passage),
}).check(
  Schema.makeFilter((row) => {
    const chapters = new Set(row.chapters.map((c) => c.start));
    const text = row.transcript.map((t) => t.text).join(" ");

    return (
      [row.chapters, row.transcript].every((sequence) =>
        sequence.every(
          (item, n) => n === 0 || item.start > (sequence[n - 1]?.start ?? -1)
        )
      ) &&
      row.interests.every(
        (i) =>
          chapters.has(i.start) &&
          (i.quote === undefined || i.quote < row.quotes.length)
      ) &&
      row.references.every((r) => chapters.has(r.start)) &&
      row.quotes.every((q) => text.includes(q.text))
    );
  })
);

const prefix = "data:image/jpeg;base64,";

const isThumbnail = (data: string) => {
  if (!data.startsWith(prefix) || data.length > 131_072) {
    return false;
  }

  const decoded = decodeImage(data.slice(prefix.length));

  if (Option.isNone(decoded)) {
    return false;
  }

  const bytes = decoded.value;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (
    bytes.length < 4 ||
    view.getUint16(0) !== 0xff_d8 ||
    view.getUint16(bytes.length - 2) !== 0xff_d9
  ) {
    return false;
  }

  let frame = false;
  let offset = 2;

  while (offset + 4 < bytes.length) {
    const marker = view.getUint16(offset);
    const size = view.getUint16(offset + 2);
    const next = offset + 2 + size;

    if (bytes[offset] !== 0xff || size < 2 || next >= bytes.length - 2) {
      return false;
    }

    if (marker === 0xff_c0 || marker === 0xff_c2) {
      if (
        frame ||
        size < 11 ||
        bytes[offset + 4] !== 8 ||
        view.getUint16(offset + 5) !== 320 ||
        view.getUint16(offset + 7) !== 320
      ) {
        return false;
      }

      frame = true;
    }

    if (marker === 0xff_da) {
      return frame && size >= 8;
    }

    offset = next;
  }

  return false;
};

const Thumbnail = Schema.Struct({
  coverKey: MediaKey,
  data: Schema.String.check(Schema.makeFilter(isThumbnail)),
});

export const Companion = Schema.Struct({
  subject: Schema.optionalKey(
    Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(60))
  ),
  thumbnail: Schema.optionalKey(Thumbnail),
  slug: label,
  podcastGuid: label,
  episodes: Schema.Array(Notes),
  videos: Schema.optionalKey(
    Schema.Array(VideoBinding).check(
      Schema.makeFilter(
        (videos) => new Set(videos.map((v) => v.id)).size === videos.length
      )
    )
  ),
}).check(
  Schema.makeFilter(
    ({ episodes }) =>
      new Set(episodes.map((e) => e.id)).size === episodes.length
  )
);

export type CompanionEpisode = typeof Notes.Type;
