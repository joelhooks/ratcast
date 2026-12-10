import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { describe, expect } from "vitest";

import { measureMp3, scanMpegAudio } from "../src/stats/AudioHeader.ts";
import { count, day, hour, transferThreshold } from "../src/stats/Counting.ts";
import type { AudioHit } from "../src/stats/Counting.ts";
import { audienceHashes, classify } from "../src/stats/Record.ts";

const start = 1_800_000_000_000;

const hit = (overrides: Partial<AudioHit> = {}): AudioHit => ({
  at: start,
  slug: "p",
  status: 206,
  kind: "audio",
  episode: "e1",
  file: "blob1",
  audience: "a".repeat(64),
  span: { start: 0, end: 600 },
  ...transferThreshold(15_560, 1800, 84),
  app: "Overcast",
  device: "Unknown",
  country: "US",
  ...overrides,
});

const mp3HeaderBytes = (bytes: Uint8Array) =>
  measureMp3(bytes.length, (offset, length) =>
    Effect.succeed(bytes.subarray(offset, offset + length))
  );

const downloads = (hits: readonly AudioHit[]) =>
  count(hits, [], start).downloads;

describe("stats counting", () => {
  it.effect(
    "skips a syncsafe ID3v2.4 tag, its footer, and leading junk before MPEG frames",
    () =>
      Effect.gen(function* parseFooter() {
        const bytes = new Uint8Array(170 + 2 * 72);
        const tag = [73, 68, 51, 4, 0, 16, 0, 0, 1, 3];
        bytes.set(tag);
        bytes.set([51, 68, 73, ...tag.slice(3)], 141);
        const frame = [255, 227, 24, 196];
        bytes.set(frame, 170);
        bytes.set(frame, 242);
        expect(yield* mp3HeaderBytes(bytes)).toBe(170);
        expect(yield* mp3HeaderBytes(bytes.subarray(170))).toBe(0);
        bytes[141] = 0;
        expect(yield* mp3HeaderBytes(bytes)).toBeNull();
      })
  );

  it.each([
    { name: "MPEG-1 44.1 kHz 128k", header: [255, 251, 144, 0], length: 417 },
    { name: "MPEG-1 48 kHz 128k", header: [255, 251, 148, 0], length: 384 },
    { name: "MPEG-1 padded 44.1 kHz", header: [255, 251, 146, 0], length: 418 },
    { name: "MPEG-2 22.05 kHz", header: [255, 243, 128, 0], length: 208 },
  ])("recognises $name frame spacing", ({ header, length }) => {
    const audio = new Uint8Array(length * 2);
    audio.set(header);
    audio.set(header, length);
    expect(scanMpegAudio(audio)).toBe(0);
  });

  it.effect(
    "skips consecutive v2.2 and v2.3 tags with unsync and an extended header",
    () =>
      Effect.gen(function* parseOldTags() {
        const bytes = new Uint8Array(40 + 2 * 417);
        bytes.set([73, 68, 51, 2, 0, 128, 0, 0, 0, 6, 255, 0, 251], 0);
        bytes.set([73, 68, 51, 3, 0, 192, 0, 0, 0, 14, 0, 0, 0, 6], 16);
        bytes.set([255, 251, 144, 0], 40);
        bytes.set([255, 251, 144, 0], 457);
        expect(yield* mp3HeaderBytes(bytes)).toBe(40);
      })
  );

  it("rejects false sync with a mismatched bitrate or sample rate and skips Info/Xing", () => {
    const offset = 1024;
    const bytes = new Uint8Array(offset + 3 * 417);
    const audio = [255, 251, 144, 0];
    bytes.set(audio);
    bytes.set([255, 251, 160, 0], 417);
    bytes.set(audio, 32);
    bytes.set([255, 251, 148, 0], 449);
    bytes.set(audio, offset);
    bytes.set([73, 110, 102, 111], offset + 36);
    bytes.set(audio, offset + 417);
    bytes.set(audio, offset + 834);
    expect(scanMpegAudio(bytes)).toBe(offset + 417);
    bytes.set([88, 105, 110, 103], offset + 36);
    expect(scanMpegAudio(bytes)).toBe(offset + 417);
  });

  it("needs both the measured header and a minute of audio, not the same number of bytes from a seek", () => {
    const threshold = transferThreshold(1_800_071, 1800, 71);
    expect(threshold.minimum).toBe(60_071);
    const skip = hit({ ...threshold, span: { start: 71, end: 60_142 } });
    expect(downloads([skip])).toEqual([]);
    expect(
      downloads([hit({ ...threshold, span: { start: 0, end: 60_070 } })])
    ).toEqual([]);
    expect(
      downloads([
        skip,
        hit({ ...threshold, at: start + 1, span: { start: 0, end: 71 } }),
      ])
    ).toHaveLength(1);
  });
  it("T2 merges ten sub-threshold ranges, including out-of-order and overlap", () => {
    const hits = Array.from({ length: 10 }, (_, i) =>
      hit({
        at: start + i,
        span: { start: i * 60, end: i * 60 + (i === 9 ? 60 : 65) },
      })
    );

    const [first, ..._rest] = hits;
    expect(first).toBeDefined();
    expect(downloads(hits.slice(0, 9))).toHaveLength(0);
    expect(downloads(hits.toReversed())).toEqual(hits.slice(-1));
  });

  it("T3 expires old fragments and does not double count overlap or combine different files", () => {
    const first = hit({ span: { start: 0, end: 400 } });
    expect(
      downloads([first, first, hit({ span: { start: 300, end: 550 } })])
    ).toEqual([]);
    expect(
      downloads([first, hit({ file: "other", span: { start: 400, end: 600 } })])
    ).toEqual([]);
    expect(
      downloads([
        first,
        hit({ at: start + day, span: { start: 400, end: 600 } }),
      ])
    ).toEqual([]);
  });

  it("T4 checkpoints a rolling 24h window across days; a duplicate can't extend it", () => {
    const first = count([hit()], [], start + hour);

    const repeat = count(
      [hit({ at: start + 23 * hour })],
      first.sessions,
      start + day
    );

    const later = count(
      [hit({ at: start + 25 * hour })],
      repeat.sessions,
      start + 26 * hour
    );

    expect([
      first.downloads.length,
      repeat.downloads.length,
      later.downloads.length,
    ]).toEqual([1, 0, 1]);
  });

  it.effect(
    "bridges a month boundary for one day with a distinct HKDF key",
    () =>
      Effect.gen(function* verifyMonthlyKey() {
        const key = Redacted.make("synthetic-key");
        const at = Date.parse("2026-11-30T23:30:00Z");

        const sign = (time: number) =>
          audienceHashes(key, time, "192.0.2.11", "Overcast/3.0");

        const prior = yield* sign(at);
        const next = yield* sign(at + hour);
        expect(next.previousAudience).toBe(prior.audience);
        expect(next.audience).not.toBe(prior.audience);
        expect((yield* sign(at + 25 * hour)).previousAudience).toBeUndefined();
        expect(
          downloads([hit({ at, ...prior }), hit({ at: at + hour, ...next })])
        ).toHaveLength(1);
      })
  );

  it("classifies bots and apps using pinned attribution, without echoing unknown UAs", () => {
    expect(
      classify("Overcast/3.0 (+http://overcast.fm/; iOS podcast app)")
    ).toMatchObject({ app: "Overcast", bot: false });
    expect(classify("Pocket Casts/7.58 (Android 12)")).toMatchObject({
      app: "Pocket Casts",
      bot: false,
    });
    expect(classify("Applebot/1.0").bot).toBe(true);
    expect(classify("atc/1.0 watchOS/10.1").bot).toBe(true);
    expect(classify("").bot).toBe(true);
    expect(classify("less-familiar-player/1.0").app).toBe("Unknown");
  });
});
