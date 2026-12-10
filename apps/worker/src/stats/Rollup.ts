import type * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  count,
  DailySchema,
  day,
  decodeHit,
  DimensionSchema,
  firstHour,
  hour,
  SessionsSchema,
  sorted,
  sumDaily,
  utcDay,
} from "./Counting.ts";
import type { AudioHit, Daily, Dimension, RawHit } from "./Counting.ts";

type Bucket = Cloudflare.R2.ReadWriteBucketClient;

type Store = Pick<Bucket, "get" | "list"> & {
  readonly put: (
    key: string,
    value: string
  ) => Effect.Effect<unknown, Cloudflare.R2.R2Error, RuntimeContext>;
};

export const rawPrefix = "stats/raw/";

export const retentionDays = 30;

const grace = 5 * 60_000;

const checkpointKey = "stats/work/checkpoint.json";

const isoHour = (at: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(at)).slice(0, 13);

export const rawHour = (at: number) =>
  `${rawPrefix}${isoHour(at).replaceAll(/[-T]/gu, "/")}/`;

const dailyKey = (date: string, slug: string) =>
  `stats/daily/${date}/${slug}.json`;

const hourlyPrefix = (date: string, slug: string) =>
  `stats/hourly/${date}/${slug}/`;

const Checkpoint = Schema.Struct({
  nextHour: Schema.Int,
  sessions: SessionsSchema,
});

const decodeCheckpoint = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Checkpoint)
);

const decodeDaily = Schema.decodeUnknownEffect(
  Schema.fromJsonString(DailySchema)
);

const listKeys = (store: Store, prefix: string) =>
  Effect.gen(function* pageKeys() {
    const keys: string[] = [];
    let cursor: string | undefined;

    for (;;) {
      const page = yield* store.list(
        cursor === undefined ? { prefix } : { prefix, cursor }
      );

      for (const object of page.objects) {
        keys.push(object.key);
      }

      if (!page.truncated) {
        return keys.toSorted((a, b) => Number(a > b) - Number(a < b));
      }

      ({ cursor } = page);
    }
  });

const read = (store: Store, key: string) =>
  store
    .get(key)
    .pipe(
      Effect.flatMap((object) =>
        object === null ? Effect.succeed(null) : object.text()
      )
    );

const mergeDays = (parts: readonly Daily[]): Daily => {
  const group = (by: Dimension) => {
    const rows = new Map<string, number>();

    for (const part of parts) {
      for (const [value, total] of part[by]) {
        rows.set(value, (rows.get(value) ?? 0) + total);
      }
    }

    return sorted(rows);
  };

  return {
    downloads: parts.reduce((total, part) => total + part.downloads, 0),
    episode: group("episode"),
    day: group("day"),
    app: group("app"),
    device: group("device"),
    country: group("country"),
  };
};

const hourFromKey = (key: string) => {
  const [year, month, date, hh] = key.slice(rawPrefix.length).split("/");

  return Date.parse(`${year}-${month}-${date}T${hh}:00:00Z`);
};

export const rollup = (store: Store, now: number) =>
  Effect.gen(function* rollupHours() {
    const closed = firstHour(now - grace);
    const stored = yield* read(store, checkpointKey);
    let checkpoint: typeof Checkpoint.Type;

    if (stored === null) {
      const page = yield* store.list({ prefix: rawPrefix, limit: 1 });
      const [first] = page.objects;
      checkpoint = {
        nextHour:
          first === undefined
            ? closed
            : Math.min(closed, hourFromKey(first.key)),
        sessions: [],
      };
    } else {
      checkpoint = yield* decodeCheckpoint(stored);
    }

    let processed = 0;

    for (; processed < 4 && checkpoint.nextHour < closed; processed += 1) {
      const at = checkpoint.nextHour;
      const raw: RawHit[] = [];

      for (const key of yield* listKeys(store, rawHour(at))) {
        const object = yield* store.get(key);

        if (object === null) {
          continue;
        }

        yield* object.body.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.filter((line) => line.length > 0),
          Stream.runForEach((line) =>
            decodeHit(line).pipe(
              Effect.tap((hit) => Effect.sync(() => raw.push(hit)))
            )
          )
        );
      }

      const { downloads, sessions } = count(
        raw,
        checkpoint.sessions,
        at + hour
      );

      const groups = new Map<string, AudioHit[]>();

      for (const hit of raw) {
        if (hit.kind === "audio") {
          groups.set(hit.slug, []);
        }
      }

      for (const hit of downloads) {
        groups.get(hit.slug)?.push(hit);
      }

      const date = utcDay(at);

      for (const [slug, hits] of sorted(groups)) {
        const prefix = hourlyPrefix(date, slug);
        yield* store.put(
          `${prefix}${isoHour(at).slice(-2)}.json`,
          JSON.stringify(sumDaily(null, hits))
        );
        const parts: Daily[] = [];

        for (const key of yield* listKeys(store, prefix)) {
          const json = yield* read(store, key);

          if (json !== null) {
            parts.push(yield* decodeDaily(json));
          }
        }

        yield* store.put(
          dailyKey(date, slug),
          JSON.stringify(mergeDays(parts))
        );
      }

      checkpoint = { nextHour: at + hour, sessions };
      yield* store.put(checkpointKey, JSON.stringify(checkpoint));
    }

    if (stored === null && processed === 0) {
      yield* store.put(checkpointKey, JSON.stringify(checkpoint));
    }

    return processed;
  });

const isDimension = Schema.is(DimensionSchema);

const dateValue = (value: string) => {
  if (!/^\d{4}-\d\d-\d\d$/u.test(value)) {
    return null;
  }

  const at = Date.parse(`${value}T00:00:00Z`);

  return Number.isFinite(at) && utcDay(at) === value ? at : null;
};

export const parseQuery = (params: URLSearchParams, now: number) => {
  const to = params.get("to") ?? utcDay(now);
  const toMs = dateValue(to);

  if (toMs === null) {
    return null;
  }

  const from = params.get("from") ?? utcDay(Math.max(0, toMs - 29 * day));
  const fromMs = dateValue(from);
  const by = params.get("by") ?? "day";

  if (
    fromMs === null ||
    fromMs > toMs ||
    toMs - fromMs >= 366 * day ||
    !isDimension(by)
  ) {
    return null;
  }

  return { from, to, fromMs, toMs, by };
};

export const reportStats = (
  store: Store,
  slug: string,
  query: NonNullable<ReturnType<typeof parseQuery>>
) =>
  Effect.gen(function* readReport() {
    const dates = Array.from(
      { length: 1 + (query.toMs - query.fromMs) / day },
      (_, index) => utcDay(query.fromMs + index * day)
    );

    const { forEach: traverse } = Effect;

    const parts = yield* traverse(
      dates,
      (date) =>
        read(store, dailyKey(date, slug)).pipe(
          Effect.flatMap((json) =>
            json === null ? Effect.succeed(null) : decodeDaily(json)
          )
        ),
      { concurrency: 8 }
    );

    const total = mergeDays(parts.filter((value) => value !== null));

    return {
      slug,
      from: query.from,
      to: query.to,
      by: query.by,
      downloads: total.downloads,
      rows: total[query.by].map(([value, downloads]) => ({ value, downloads })),
    };
  });
