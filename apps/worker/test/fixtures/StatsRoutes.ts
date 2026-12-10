import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";

import type { Route } from "../../src/App.ts";
import { mediaObjectKey } from "../../src/Keys.ts";
import { bearerAuthorized } from "../../src/OperatorToken.ts";
import { PrivateObjects } from "../../src/PrivateBucket.ts";
import { day, hour } from "../../src/stats/Counting.ts";
import type { AudioHit } from "../../src/stats/Counting.ts";
import { rawHour, rawPrefix, rollup } from "../../src/stats/Rollup.ts";
import { Stats } from "../../src/stats/StatsBuffer.ts";

declare const crypto: Crypto & {
  readonly DigestStream: new (
    algorithm: string
  ) => WritableStream<Uint8Array> & { readonly digest: Promise<ArrayBuffer> };
};

export const StatsRoutes = Effect.gen(function* StatsRoutes() {
  const stats = yield* Stats;
  const { client } = yield* PrivateObjects;

  const listRaw = Effect.gen(function* listFixtureRecords() {
    const page = yield* client.list({ prefix: rawPrefix });
    const contents: string[] = [];

    for (const { key } of page.objects) {
      const object = yield* client.get(key);

      if (object !== null) {
        contents.push(yield* object.text());
      }
    }

    return HttpServerResponse.text(contents.join(""));
  });

  const runRollup = (operation: string, at: number) =>
    operation === "rollup"
      ? stats.rollup(at)
      : rollup(
          {
            ...client,
            put: (key, payload) =>
              key === "stats/work/checkpoint.json"
                ? Effect.die(new Error("synthetic crash after daily write"))
                : client.put(key, payload),
          },
          at
        ).pipe(Effect.catchCause(() => Effect.succeed(-1)));

  const readDaily = (date: string | undefined, slug: string | undefined) =>
    Effect.gen(function* readDailyObject() {
      if (date === undefined || slug === undefined) {
        return Option.none();
      }

      const object = yield* client.get(`stats/daily/${date}/${slug}.json`);

      return Option.some(
        object === null
          ? HttpServerResponse.empty({ status: 404 })
          : HttpServerResponse.text(yield* object.text())
      );
    });

  const mediaDigest = Effect.fnUntraced(function* mediaDigest(
    show: string,
    id: string
  ) {
    const object = yield* client.get(
      mediaObjectKey(show, `episodes/${id}.mp3`)
    );

    const readable = object?.readable;

    if (readable === undefined) {
      return HttpServerResponse.empty({ status: 404 });
    }

    const sink = new crypto.DigestStream("SHA-256");
    yield* Effect.promise(() => readable.pipeTo(sink));
    const hash = new Uint8Array(yield* Effect.promise(() => sink.digest));

    return HttpServerResponse.text(
      Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("")
    );
  });

  const resetRollup = Effect.gen(function* resetRollup() {
    for (const prefix of ["stats/work/", "stats/daily/", "stats/hourly/"]) {
      for (const { key } of (yield* client.list({ prefix })).objects) {
        yield* client.delete(key);
      }
    }

    return Option.some(HttpServerResponse.empty());
  });

  const seedRolling = Effect.fnUntraced(function* seedRolling(input: {
    at: number;
    slug: string | undefined;
  }) {
    const { at, slug: show = "rolling" } = input;

    for (const time of [at, at + 23 * hour, at + day + hour]) {
      const hit: AudioHit = {
        at: time,
        slug: show,
        kind: "audio",
        status: 200,
        episode: "rolling-episode",
        file: "rolling-object",
        audience: "a".repeat(64),
        minimum: 2000,
        measurement: { rule: "whole-short" },
        span: { start: 0, end: 2000 },
        app: "Overcast",
        device: "Phone",
        country: "AU",
      };

      yield* client.put(
        `${rawHour(time)}${show}/fixture.ndjson`,
        `${JSON.stringify(hit)}\n`
      );
    }

    return Option.some(HttpServerResponse.empty());
  });

  const route: Route<RuntimeContext> = (request, path) =>
    Effect.gen(function* serveStatsFixture() {
      if (
        !path.startsWith("/__stats/") ||
        !(yield* bearerAuthorized(request.headers.authorization))
      ) {
        return Option.none();
      }

      const [operation, value, slug] = path
        .slice("/__stats/".length)
        .split("/");

      const at = Number(value);

      if (operation === "flush" && slug !== undefined && Number.isFinite(at)) {
        yield* stats.flush(slug, at);

        return Option.some(HttpServerResponse.empty());
      }

      if (operation === "files") {
        return Option.some(yield* listRaw);
      }

      if (
        (operation === "rollup" || operation === "fail-rollup") &&
        Number.isFinite(at)
      ) {
        return Option.some(
          HttpServerResponse.jsonUnsafe(yield* runRollup(operation, at))
        );
      }

      if (operation === "media-digest") {
        return Option.some(yield* mediaDigest(value ?? "", slug ?? ""));
      }

      if (operation === "daily") {
        return yield* readDaily(value, slug);
      }

      if (operation === "reset-rollup") {
        return yield* resetRollup;
      }

      if (operation === "seed-rolling" && Number.isFinite(at)) {
        return yield* seedRolling({ at, slug });
      }

      if (operation === "slow-state") {
        const marker = yield* client.head("test/stats-failed");

        return Option.some(
          HttpServerResponse.empty({ status: marker === null ? 404 : 204 })
        );
      }

      return Option.none();
    }).pipe(Effect.orDie);

  return route;
});
