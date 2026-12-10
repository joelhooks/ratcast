import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { expect } from "vitest";

import {
  dimensions,
  firstHour,
  hour,
  RawHitSchema,
  utcDay,
} from "../src/stats/Counting.ts";
import RatcastTestWorker from "./fixtures/RatcastTestWorker.ts";
import {
  auth,
  episodeFor,
  harness,
  ratcast,
  token,
  waitFor,
} from "./support.ts";

const { test } = harness("stats");

const sentinel = "203.0.113.219";

const overcast = "Overcast/3.0 (+http://overcast.fm/; iOS podcast app)";

const pocket = "Pocket Casts/7.58 (Android 12)";

const longHeader = 71;

const longThreshold = longHeader + 60_000;

const artBytes = 1024 * 1024 * 3;

const withArt = (audio: Uint8Array) => {
  const descriptor = new Uint8Array([
    0,
    ...new TextEncoder().encode("image/bmp"),
    0,
    3,
    0,
  ]);

  const bmpSize = 54 + artBytes;
  const apicSize = descriptor.length + bmpSize;
  const tagSize = 10 + apicSize;
  const bytes = new Uint8Array(10 + tagSize + audio.length);
  const view = new DataView(bytes.buffer);

  bytes.set([73, 68, 51, 3, 0, 0], 0);
  bytes.set(
    [3, 2, 1, 0].map((power) => Math.floor(tagSize / 128 ** power) % 128),
    6
  );
  bytes.set([65, 80, 73, 67], 10);
  view.setUint32(14, apicSize);
  bytes.set(descriptor, 20);

  const bmp = 20 + descriptor.length;

  bytes.set([66, 77], bmp);
  view.setUint32(bmp + 2, bmpSize, true);
  view.setUint32(bmp + 10, 54, true);
  view.setUint32(bmp + 14, 40, true);
  view.setUint32(bmp + 18, 1024, true);
  view.setUint32(bmp + 22, 1024, true);
  view.setUint16(bmp + 26, 1, true);
  view.setUint16(bmp + 28, 24, true);
  bytes.set(audio, 10 + tagSize);

  return bytes;
};

const sha256 = (bytes: Uint8Array<ArrayBuffer>) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", bytes)).pipe(
    Effect.map((digest) =>
      Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0")
      ).join("")
    )
  );

const audioFixture = (name: string) =>
  Effect.gen(function* readAudioFixture() {
    const fs = yield* FileSystem.FileSystem;

    return yield* fs.readFile(
      fileURLToPath(new URL(`fixtures/${name}`, import.meta.url))
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.orDie);

const longMp3 = Effect.gen(function* loadFixture() {
  const sample = yield* audioFixture("silence-id3.mp3");

  const frame = sample.subarray(longHeader, longHeader + 72);
  const body = new Uint8Array(longHeader + 25_000 * frame.length);

  body.set(sample.subarray(0, longHeader));

  for (let at = longHeader; at < body.length; at += frame.length) {
    body.set(frame, at);
  }

  return body;
});

const cli = fileURLToPath(new URL("../../cli/src/main.ts", import.meta.url));

const decode = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      downloads: Schema.Int,
      rows: Schema.Array(
        Schema.Struct({ value: Schema.String, downloads: Schema.Int })
      ),
    })
  )
);

const decodeRaw = Schema.decodeUnknownEffect(
  Schema.fromJsonString(RawHitSchema)
);

const cliReport = (url: string, from: string, to: string, by: string) =>
  Effect.scoped(
    Effect.gen(function* invokeCli() {
      const processSpawner = yield* ChildProcessSpawner;

      const processHandle = yield* processSpawner.spawn(
        ChildProcess.make(
          process.execPath,
          [cli, "stats", "stats", "--from", from, "--to", to, "--by", by],
          {
            env: { RATCAST_URL: url, RATCAST_OPERATOR_TOKEN: token },
          }
        )
      );

      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          processHandle.stdout.pipe(Stream.decodeText(), Stream.mkString),
          processHandle.stderr.pipe(Stream.decodeText(), Stream.mkString),
          processHandle.exitCode,
        ],
        { concurrency: 3 }
      );

      expect(exitCode, stderr).toBe(0);
      expect(stdout).not.toContain(sentinel);

      return yield* decode(stdout);
    })
  ).pipe(Effect.provide(NodeServices.layer));

const config = ConfigProvider.fromUnknown({
  RATCAST_OPERATOR_TOKEN: token,
  RATCAST_STATS_KEY: "synthetic-stats-key",
});

test.provider(
  "T1–T11: raw workerd traffic, restart, private report and CLI",
  (stack) =>
    Effect.gen(function* exerciseStats() {
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors; local tests close them with orDie.
      const worker = yield* stack.deploy(RatcastTestWorker).pipe(Effect.orDie);
      const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);
      const api = ratcast(url);

      const testCall = (path: string) =>
        api.call(`/__stats/${path}`, { headers: auth });

      const putAudio = (
        id: string,
        body: Uint8Array,
        type = "audio/mpeg",
        duration: string | null = "1800"
      ) =>
        api.call(`/admin/media/stats/episodes/${id}.mp3`, {
          method: "PUT",
          headers: {
            ...auth,
            "content-type": type,
            ...(duration === null
              ? undefined
              : { "x-ratcast-duration": duration }),
          },
          body,
        });

      const putLong = (
        id: string,
        body: Uint8Array,
        type = "audio/mpeg",
        duration: string | null = "1800",
        episodeDuration = 1800
      ) =>
        Effect.gen(function* seedLongEpisode() {
          const episode = {
            ...episodeFor(id, body.length),
            audioType: type === "audio/mp4" ? "audio/mp4" : "audio/mpeg",
            duration: episodeDuration,
          };

          expect((yield* putAudio(id, body, type, duration)).status).toBe(201);
          expect(
            (yield* api.command("PutEpisode", "stats", `episode-stats-${id}`, {
              episode,
            })).status
          ).toBe(200);
        });

      const publish = (
        slug: string,
        ids: readonly string[],
        extra = Effect.void
      ) =>
        Effect.gen(function* publishFixture() {
          const seeded = yield* api.seed(slug, ids, 2000);
          expect(
            seeded.every((status) => status === 200 || status === 201)
          ).toBe(true);
          yield* extra;
          expect(
            (yield* api.command("Publish", slug, `publish-${slug}`, {
              releaseId: "r-1",
            })).status
          ).toBe(200);
          yield* waitFor(
            `live ${slug}`,
            api.call(`/shows/${slug}/feed.xml`),
            (res) => res.status === 200,
            20_000
          );
        });

      const sample = yield* longMp3;
      const art = withArt(sample);
      const nonMp3 = yield* audioFixture("silence-aac.m4a");
      const prefixWithArt = art.length - sample.length + longHeader;

      yield* publish(
        "stats",
        ["whole", "ranges", "small", "noise"],
        Effect.gen(function* seedMeasured() {
          yield* putLong(
            "long",
            sample,
            "audio/mp3; charset=binary",
            "1800",
            1802
          );

          const amended = {
            ...episodeFor("long", sample.length),
            duration: 1803,
          };

          expect(
            (yield* api.command("PutEpisode", "stats", "bad-duration", {
              episode: amended,
            })).status
          ).toBe(422);
          expect((yield* testCall("media-digest/stats/long")).text).toBe(
            yield* sha256(sample)
          );
          yield* putLong("art", art, "Audio/X-MPEG; charset=binary");
          const broken = sample.slice(0, 2000);
          broken[6] = 128;
          yield* putLong("broken", broken);
          yield* putLong("mp4", nonMp3, "audio/mp4", "60", 60);
          yield* putLong("missing", sample.slice(0, 2000), "audio/mpeg", null);
          yield* putLong("zero", sample.slice(0, 2000), "audio/mpeg", "0");
          const large = new Uint8Array(60 * 1024 * 1024);

          for (let offset = 0; offset < large.length; offset += art.length) {
            large.set(art.subarray(0, large.length - offset), offset);
          }

          expect((yield* putAudio("large", large)).status).toBe(201);
          expect((yield* testCall("media-digest/stats/large")).text).toBe(
            yield* sha256(large)
          );
        })
      );
      yield* publish("slow-stats", ["slow"]);

      const headers = {
        "user-agent": overcast,
        "cf-connecting-ip": sentinel,
        referer: `https://local.invalid/${sentinel}`,
      };

      const media = (id: string, extra: Record<string, string> = {}) =>
        api.call(`/media/stats/episodes/${id}.mp3`, {
          headers: { ...headers, ...extra },
        });

      const now = yield* Clock.currentTimeMillis;
      const whole = yield* media("whole");
      expect([
        whole.status,
        whole.bytes,
        whole.headers["content-length"],
      ]).toEqual([200, 2000, "2000"]);
      expect(
        (yield* media("whole", { referer: "https://other.invalid/" })).status
      ).toBe(200);
      expect((yield* media("whole", { "user-agent": pocket })).status).toBe(
        200
      );

      for (let index = 0; index < 10; index += 1) {
        const reply = yield* media("ranges", {
          range: `bytes=${index * 200}-${index * 200 + 199}`,
        });

        expect([
          reply.status,
          reply.bytes,
          reply.headers["content-length"],
        ]).toEqual([206, 200, "200"]);
      }

      expect(
        (yield* media("long", { range: `bytes=0-${longThreshold - 1}` })).bytes
      ).toBe(longThreshold);
      expect(
        (yield* media("long", {
          range: `bytes=0-${longThreshold - 2}`,
          "user-agent": `${overcast} second-device`,
        })).bytes
      ).toBe(longThreshold - 1);
      expect(
        (yield* media("art", {
          range: `bytes=0-${prefixWithArt + 60_000 - 1}`,
        })).bytes
      ).toBe(prefixWithArt + 60_000);
      expect(
        (yield* media("mp4", { range: `bytes=0-${nonMp3.length - 2}` })).bytes
      ).toBe(nonMp3.length - 1);
      expect((yield* media("missing")).bytes).toBe(2000);
      expect((yield* media("zero")).bytes).toBe(2000);
      expect((yield* media("broken", { range: "bytes=0-1998" })).bytes).toBe(
        1999
      );
      expect((yield* media("small", { range: "bytes=0-1998" })).status).toBe(
        206
      );
      expect((yield* media("noise", { range: "bytes=0-1" })).status).toBe(206);
      expect(
        (yield* api.call("/media/stats/episodes/noise.mp3", {
          method: "HEAD",
          headers,
        })).status
      ).toBe(200);
      expect((yield* media("noise", { range: "bytes=9999-" })).status).toBe(
        416
      );
      expect(
        (yield* media("noise", { "user-agent": "Applebot/1.0" })).status
      ).toBe(200);
      expect((yield* media("noise", { "user-agent": "" })).status).toBe(200);

      const slow = yield* api.call("/media/slow-stats/episodes/slow.mp3", {
        headers,
      });

      expect([slow.status, slow.bytes]).toEqual([200, 2000]);
      expect((yield* testCall("slow-state")).status).toBe(404);
      yield* waitFor(
        "detached recording failure",
        testCall("slow-state"),
        ({ status }) => status === 204,
        15_000
      );

      const end = yield* Clock.currentTimeMillis;

      const flush = Effect.gen(function* flush() {
        yield* testCall(`flush/${now}/stats`);

        if (firstHour(end) !== firstHour(now)) {
          yield* testCall(`flush/${end}/stats`);
        }

        return yield* testCall("files");
      });

      const raw = yield* waitFor(
        "all detached media hits",
        flush,
        ({ text }) => text.trim().split("\n").length === 26,
        15_000
      );

      expect(raw.text).not.toContain(sentinel);
      expect(raw.text).not.toContain(overcast);

      const { forEach: traverse } = Effect;

      const hits = yield* traverse(raw.text.trim().split("\n"), (line) =>
        decodeRaw(line)
      );

      const audioHits = hits.filter((hit) => hit.kind === "audio");
      const nearComplete = audioHits.find((hit) => hit.episode === "small");
      expect(nearComplete).toMatchObject({
        minimum: 2000,
        span: { start: 0, end: 1999 },
        measurement: { rule: "whole-short" },
      });
      expect(audioHits.find((hit) => hit.episode === "long")).toMatchObject({
        minimum: longThreshold,
        measurement: { rule: "minute-audio", headerBytes: longHeader },
      });
      expect(audioHits.find((hit) => hit.episode === "broken")).toMatchObject({
        minimum: 2000,
        measurement: { rule: "whole-unparsed" },
      });
      expect(audioHits.find((hit) => hit.episode === "art")).toMatchObject({
        minimum: prefixWithArt + 60_000,
        measurement: { rule: "minute-audio", headerBytes: prefixWithArt },
      });
      expect(audioHits.find((hit) => hit.episode === "mp4")).toMatchObject({
        minimum: nonMp3.length,
        measurement: { rule: "whole-unparsed" },
      });
      expect(
        audioHits.some(
          (hit) => hit.episode === "missing" || hit.episode === "zero"
        )
      ).toBe(false);
      const wholeHits = audioHits.filter((hit) => hit.episode === "whole");
      expect(new Set(wholeHits.map((hit) => hit.audience)).size).toBe(2);
      expect(hits.filter((hit) => hit.kind === "metadata")).toHaveLength(1);
      expect(
        hits
          .filter((hit) => hit.kind === "ignored")
          .map((hit) => hit.status)
          .toSorted((a, b) => a - b)
      ).toEqual([200, 200, 200, 416]);
      expect(hits.filter((hit) => hit.kind === "bot")).toHaveLength(2);
      const thresholdRun = firstHour(end) + hour + 6 * 60_000;
      const from = utcDay(now);
      const to = utcDay(end);
      expect((yield* testCall(`fail-rollup/${thresholdRun}`)).text).toBe("-1");
      const interrupted = yield* testCall(`daily/${from}/stats`);
      expect(interrupted.status).toBe(200);
      expect((yield* testCall(`rollup/${thresholdRun}`)).status).toBe(200);
      const daily = yield* testCall(`daily/${from}/stats`);

      if (from === to) {
        expect(daily.text).toBe(interrupted.text);
      }

      expect(daily.text).not.toMatch(/audience|203\.0\.113\.219/u);
      expect((yield* testCall(`rollup/${thresholdRun}`)).text).toBe("0");
      expect((yield* testCall(`daily/${from}/stats`)).text).toBe(daily.text);
      const finalDay = yield* testCall(`daily/${to}/stats`);
      expect((yield* testCall("reset-rollup")).status).toBe(204);
      expect((yield* testCall(`rollup/${thresholdRun}`)).status).toBe(200);
      expect((yield* testCall(`daily/${from}/stats`)).text).toBe(daily.text);
      expect((yield* testCall(`daily/${to}/stats`)).text).toBe(finalDay.text);
      const statsPath = `/api/stats/stats?from=${from}&to=${to}`;
      expect((yield* api.call(statsPath)).status).toBe(401);
      expect(
        (yield* api.call(`${statsPath}&by=invalid`, { headers: auth })).status
      ).toBe(400);

      for (const by of dimensions) {
        const response = yield* api.call(`${statsPath}&by=${by}`, {
          headers: auth,
        });

        expect(response.status).toBe(200);
        expect(response.text).not.toContain(sentinel);
        const summary = yield* decode(response.text);
        expect(summary.downloads).toBe(5);

        if (by === "episode") {
          expect(summary.rows).toEqual([
            { value: "art", downloads: 1 },
            { value: "long", downloads: 1 },
            { value: "ranges", downloads: 1 },
            { value: "whole", downloads: 2 },
          ]);
        }

        if (by === "app") {
          expect(summary.rows).toEqual([
            { value: "Overcast", downloads: 4 },
            { value: "Pocket Casts", downloads: 1 },
          ]);
        }

        if (by === "episode" || by === "app" || by === "day") {
          expect(yield* cliReport(url, from, to, by)).toEqual(summary);
        }
      }

      const start = firstHour(end) + hour;
      expect((yield* testCall(`seed-rolling/${start}`)).status).toBe(204);

      const totals = () =>
        api
          .call(
            `/api/stats/rolling?from=${utcDay(start)}&to=${utcDay(start + 26 * hour)}`,
            { headers: auth }
          )
          .pipe(
            Effect.flatMap(({ text }) => decode(text)),
            Effect.map(({ downloads }) => downloads)
          );

      for (const [hours, expected] of [
        [1, 1],
        [24, 1],
        [26, 2],
      ] as const) {
        const clock = start + hours * hour + 6 * 60_000;

        for (let tick = 0; tick < 7; tick += 1) {
          const receipt = yield* testCall(`rollup/${clock}`);
          expect(receipt.status).toBe(200);

          if (receipt.text === "0") {
            break;
          }
        }

        expect(yield* totals()).toBe(expected);
      }

      expect((yield* testCall(`seed-rolling/${start}/late`)).status).toBe(204);
      expect((yield* testCall("files")).text).toContain('"slug":"late"');
      expect(
        (yield* testCall(`rollup/${start + 27 * hour + 6 * 60_000}`)).status
      ).toBe(200);

      for (const date of new Set(
        [start, start + 23 * hour, start + 25 * hour].map(utcDay)
      )) {
        expect((yield* testCall(`daily/${date}/late`)).status).toBe(404);
      }

      expect(yield* totals()).toBe(2);
    }).pipe(Effect.provideService(ConfigProvider.ConfigProvider, config)),
  120_000
);
