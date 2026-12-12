import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expect } from "vitest";

import RatcastWorker, { reconcileCron } from "../src/RatcastWorker.ts";
import {
  auth,
  harness,
  jsonBody,
  ratcast,
  token,
  tokenConfig,
  waitFor,
} from "./support.ts";

const { test } = harness("public");

const audioSize = 2000;

const media = "/media/p/episodes/e1.mp3";

test.provider(
  "S2 and S3 on the product Worker: public reads with no token, private 401, Range answers",
  (stack) =>
    Effect.gen(function* publicRoutes() {
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors; the local test closes them with orDie.
      const worker = yield* stack.deploy(RatcastWorker).pipe(Effect.orDie);
      const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);
      const api = ratcast(url);

      expect(yield* api.seed("p", ["e1"], audioSize)).toEqual([
        200, 201, 201, 200,
      ]);
      expect(
        (yield* api.command("Publish", "p", "publish-p", { releaseId: "r-1" }))
          .status
      ).toBe(200);

      const feed = yield* waitFor(
        "product feed",
        api.call("/shows/p/feed.xml"),
        (reply) => reply.status === 200,
        20_000
      );

      expect(feed.headers["content-type"]).toBe("application/rss+xml");
      expect(feed.headers["cache-control"]).toBe("public, max-age=60");
      expect(feed.headers["content-length"]).toBe(String(feed.bytes));
      expect(feed.text).toContain(`${url.replace(/\/+$/u, "")}${media}`);

      expect((yield* api.call("/")).status).toBe(404);
      expect((yield* api.call("/", { method: "HEAD" })).status).toBe(404);

      const feedHead = yield* api.call("/shows/p/feed.xml", { method: "HEAD" });
      expect([
        feedHead.status,
        feedHead.headers["content-length"],
        feedHead.bytes,
      ]).toEqual([200, String(feed.bytes), 0]);

      const whole = yield* api.call(media);
      expect([
        whole.status,
        whole.bytes,
        whole.headers["content-length"],
      ]).toEqual([200, audioSize, String(audioSize)]);
      expect(whole.headers["accept-ranges"]).toBe("bytes");
      expect(whole.headers["content-type"]).toBe("audio/mpeg");
      expect(whole.headers["cache-control"]).toBe("public, no-cache");

      const head = yield* api.call(media, { method: "HEAD" });
      expect([head.status, head.headers["content-length"], head.bytes]).toEqual(
        [200, String(audioSize), 0]
      );

      const etag = whole.headers.etag ?? "missing";
      const lastModified = whole.headers["last-modified"] ?? "missing";
      expect(etag).toMatch(/^".+"$/u);
      expect(lastModified).toContain("GMT");

      const conditions = [
        [{ "if-none-match": `"another", W/${etag}` }, 304, 0],
        [{ "if-none-match": "*", range: "bytes=0-1" }, 304, 0],
        [{ "if-modified-since": lastModified }, 304, 0],
        [
          { "if-none-match": '"another"', "if-modified-since": lastModified },
          200,
          audioSize,
        ],
        [{ "if-range": etag, range: "bytes=0-1" }, 206, 2],
        [{ "if-range": lastModified, range: "bytes=0-1" }, 206, 2],
        [{ "if-range": `W/${etag}`, range: "bytes=0-1" }, 200, audioSize],
        [{ "if-range": '"another"', range: "bytes=0-1" }, 200, audioSize],
      ] as const;

      for (const [headers, status, bytes] of conditions) {
        const reply = yield* api.call(media, { headers });
        expect([reply.status, reply.bytes], JSON.stringify(headers)).toEqual([
          status,
          bytes,
        ]);
        expect(reply.headers.etag).toBe(etag);
      }

      const cachedHead = yield* api.call(media, {
        method: "HEAD",
        headers: { "if-none-match": etag },
      });

      expect([cachedHead.status, cachedHead.bytes]).toEqual([304, 0]);

      const ranges = [
        ["bytes=0-1023", 206, "bytes 0-1023/2000", 1024],
        ["bytes=1000-", 206, "bytes 1000-1999/2000", 1000],
        ["bytes=-100", 206, "bytes 1900-1999/2000", 100],
        ["bytes=1990-5000", 206, "bytes 1990-1999/2000", 10],
        ["bytes=2000-", 416, "bytes */2000", 0],
        ["bytes=5000-6000", 416, "bytes */2000", 0],
      ] as const;

      for (const [range, status, contentRange, bytes] of ranges) {
        const reply = yield* api.call(media, { headers: { range } });
        expect([
          range,
          reply.status,
          reply.headers["content-range"],
          reply.bytes,
        ]).toEqual([range, status, contentRange, bytes]);

        if (status === 206) {
          expect(reply.headers["content-length"]).toBe(String(bytes));
        }
      }

      expect((yield* api.call("/media/p/episodes/none.mp3")).status).toBe(404);
      expect((yield* api.call("/shows/nobody/feed.xml")).status).toBe(404);

      for (const malformed of [
        "/media/p/episodes/%E0%A4%A.mp3",
        "/shows/%ZZ/feed.xml",
      ]) {
        expect([malformed, (yield* api.call(malformed)).status]).toEqual([
          malformed,
          400,
        ]);
      }

      expect(
        (yield* api.upload("p", "episodes/e2.mp3", "audio/mpeg", 300)).status
      ).toBe(201);
      expect(yield* api.seed("q", ["e1"], audioSize)).toEqual([
        200, 201, 201, 200,
      ]);

      for (const unreleased of [
        "/media/p/episodes/e2.mp3",
        "/media/q/episodes/e1.mp3",
        "/media/q/cover.png",
      ]) {
        for (const method of ["GET", "HEAD"] as const) {
          const reply = yield* api.call(unreleased, { method });
          expect([unreleased, method, reply.status]).toEqual([
            unreleased,
            method,
            404,
          ]);
        }
      }

      const wrong = { authorization: "Bearer not-the-token" };

      const longer = { authorization: `Bearer ${token}-and-then-some` };

      const privateCalls = [
        ["/api/Publish", "POST", {}],
        ["/api/Publish", "POST", wrong],
        ["/api/Publish", "POST", longer],
        ["/api/ShowStatus/p", "GET", {}],
        ["/api/ShowStatus/p", "GET", wrong],
        ["/admin/reconcile", "POST", {}],
        ["/admin/reconcile", "POST", wrong],
        ["/admin/media/p/sneaky.mp3", "PUT", {}],
        ["/admin/media/p/sneaky.mp3", "PUT", wrong],
        ["/admin/media/p/episodes/e1.mp3", "HEAD", {}],
        ["/admin/media/p/episodes/e1.mp3", "HEAD", longer],
      ] as const;

      for (const [path, method, headers] of privateCalls) {
        const reply = yield* api.call(
          path,
          method === "GET" || method === "HEAD"
            ? { method, headers }
            : {
                method,
                headers: { ...headers, "content-type": "application/json" },
                body: jsonBody({
                  target: "p",
                  commandId: "intruder",
                  input: { releaseId: "r-9" },
                }),
              }
        );

        expect([
          path,
          method,
          Object.keys(headers).length,
          reply.status,
        ]).toEqual([path, method, Object.keys(headers).length, 401]);
      }

      expect((yield* api.call("/media/p/sneaky.mp3")).status).toBe(404);
      expect(
        (yield* api.call("/api/ShowStatus/p", { headers: auth })).status
      ).toBe(200);

      expect(
        (yield* api.upload("p", "episodes/e1.mp3", "audio/mpeg", 10)).status
      ).toBe(409);
      expect(
        (yield* api.upload("p", "notes.txt", "text/plain", 10)).status
      ).toBe(415);

      const cron = yield* api.call(
        `/cdn-cgi/handler/scheduled?cron=${encodeURIComponent(reconcileCron)}`
      );

      expect([cron.status, cron.text]).toEqual([200, cron.text]);
    }).pipe(Effect.provideService(ConfigProvider.ConfigProvider, tokenConfig)),
  180_000
);

const StatusLine = Schema.Struct({
  live: Schema.Int,
  schedules: Schema.Array(Schema.Struct({ outcome: Schema.String })),
});

const decodeStatus = Schema.decodeEffect(Schema.fromJsonString(StatusLine));

test.provider.skipIf(process.env.RATCAST_FAULTS !== "1")(
  "S5 on the product Worker: the production cron handler, with no /admin/reconcile call, fires a stranded schedule",
  (stack) =>
    Effect.gen(function* productCron() {
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors; the local test closes them with orDie.
      const worker = yield* stack.deploy(RatcastWorker).pipe(Effect.orDie);
      const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);
      const api = ratcast(url);

      const status = api.call("/api/ShowStatus/cron", { headers: auth }).pipe(
        Effect.flatMap((reply) => decodeStatus(reply.text)),
        Effect.orDie
      );

      expect(yield* api.seed("cron", ["e1"], audioSize)).toEqual([
        200, 201, 201, 200,
      ]);

      const now = yield* waitFor(
        "outside the automatic cron window",
        Clock.currentTimeMillis,
        (time) => time % 60_000 < 48_000,
        15_000
      );

      const dueAt = now + 2000;

      expect(
        (yield* api.command("SchedulePublish", "cron", "schedule-cron", {
          releaseId: "fault-c4",
          dueAt,
        })).status
      ).toBe(200);

      yield* waitFor(
        "product cron: past the due time",
        Clock.currentTimeMillis,
        (time) => time >= dueAt + 2500,
        10_000
      );

      expect(yield* status).toEqual({
        live: 0,
        schedules: [{ outcome: "waiting" }],
      });

      const cron = yield* api.call(
        `/cdn-cgi/handler/scheduled?cron=${encodeURIComponent(reconcileCron)}`
      );

      expect(cron.status).toBe(200);

      yield* waitFor(
        "product cron: live",
        status,
        (line) => line.live === 1,
        15_000
      );
    }).pipe(Effect.provideService(ConfigProvider.ConfigProvider, tokenConfig)),
  180_000
);
