import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

export const hour = 3_600_000;

export const day = 24 * hour;

export const utcDay = (at: number) =>
  DateTime.formatIsoDateUtc(DateTime.makeUnsafe(at));

export const firstHour = (at: number) => Math.floor(at / hour) * hour;

const nat = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const positive = Schema.Int.check(Schema.isGreaterThan(0));

const hash = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));

const span = Schema.Struct({ start: nat, end: positive });

const fragment = Schema.Struct({
  ...span.fields,
  at: nat,
  file: Schema.String,
});

const base = { at: nat, slug: Schema.String, status: nat };

const label = Schema.String;

export const RawHitSchema = Schema.Union([
  Schema.Struct({
    ...base,
    kind: Schema.Literals(["ignored", "metadata", "bot", "unidentified"]),
  }),
  Schema.Struct({
    ...base,
    kind: Schema.Literal("audio"),
    episode: label,
    file: label,
    audience: hash,
    previousAudience: Schema.optional(hash),
    span,
    minimum: positive,
    measurement: Schema.Union([
      Schema.Struct({
        rule: Schema.Literal("minute-audio"),
        headerBytes: nat,
      }),
      Schema.Struct({
        rule: Schema.Literals(["whole-short", "whole-unparsed"]),
      }),
    ]),
    app: label,
    device: label,
    country: label,
  }),
]);

export type RawHit = typeof RawHitSchema.Type;

export type AudioHit = Extract<RawHit, { readonly kind: "audio" }>;

export const decodeHit = Schema.decodeUnknownEffect(
  Schema.fromJsonString(RawHitSchema)
);

const session = Schema.Struct({
  countedAt: Schema.NullOr(nat),
  fragments: Schema.Array(fragment),
});

type Session = typeof session.Type;

export const SessionsSchema = Schema.Array(
  Schema.Tuple([Schema.String, session])
);

export type Sessions = typeof SessionsSchema.Type;

export const dimensions = [
  "episode",
  "day",
  "app",
  "device",
  "country",
] as const;

export type Dimension = (typeof dimensions)[number];

export const DimensionSchema = Schema.Literals(dimensions);

export const Totals = Schema.Array(Schema.Tuple([label, nat]));

export const DailySchema = Schema.Struct({
  downloads: nat,
  episode: Totals,
  day: Totals,
  app: Totals,
  device: Totals,
  country: Totals,
});

export type Daily = typeof DailySchema.Type;

const compare = (a: string, b: string) => Number(a > b) - Number(a < b);

export const sorted = <T>(map: ReadonlyMap<string, T>) =>
  [...map].toSorted(([a], [b]) => compare(a, b));

const covered = (fragments: readonly (typeof span.Type)[]) => {
  let bytes = 0;
  let end = 0;

  for (const s of fragments.toSorted((a, b) => a.start - b.start)) {
    bytes += Math.max(0, s.end - Math.max(s.start, end));
    end = Math.max(end, s.end);
  }

  return bytes;
};

interface TransferThreshold {
  readonly minimum: number;
  readonly measurement: AudioHit["measurement"];
}

export const transferThreshold = (
  size: number,
  seconds: number,
  headerBytes: number | null
): TransferThreshold => {
  if (seconds > 0 && seconds < 60) {
    return { minimum: size, measurement: { rule: "whole-short" } };
  }

  if (
    !Number.isFinite(seconds) ||
    seconds < 60 ||
    headerBytes === null ||
    !Number.isSafeInteger(headerBytes) ||
    headerBytes < 0 ||
    headerBytes >= size
  ) {
    return { minimum: size, measurement: { rule: "whole-unparsed" } };
  }

  return {
    minimum: headerBytes + Math.ceil((60 * (size - headerBytes)) / seconds),
    measurement: { rule: "minute-audio", headerBytes },
  };
};

const qualifies = (hit: AudioHit, fragments: readonly (typeof span.Type)[]) => {
  if (covered(fragments) < hit.minimum) {
    return false;
  }

  const header =
    hit.measurement.rule === "minute-audio" ? hit.measurement.headerBytes : 0;

  return (
    header === 0 ||
    covered(
      fragments.flatMap(({ start, end }) =>
        start < header ? [{ start, end: Math.min(end, header) }] : []
      )
    ) === header
  );
};

const activeAt = (state: Session | undefined, at: number): Session => ({
  countedAt:
    state !== undefined &&
    state.countedAt !== null &&
    at - state.countedAt < day
      ? state.countedAt
      : null,
  fragments: state?.fragments.filter((f) => at - f.at < day) ?? [],
});

export const count = (
  raw: readonly RawHit[],
  before: Sessions,
  cutoff: number
) => {
  const state = new Map(before);
  const downloads: AudioHit[] = [];

  const hits = raw
    .filter((hit) => hit.kind === "audio")
    .toSorted(
      (a, b) => a.at - b.at || compare(JSON.stringify(a), JSON.stringify(b))
    );

  for (const hit of hits) {
    const key = JSON.stringify([hit.slug, hit.episode, hit.audience]);

    const previous =
      hit.previousAudience === undefined
        ? undefined
        : JSON.stringify([hit.slug, hit.episode, hit.previousAudience]);

    const current = activeAt(
      state.get(key) ??
        (previous === undefined ? undefined : state.get(previous)),
      hit.at
    );

    if (previous !== undefined) {
      state.delete(previous);
    }

    if (current.countedAt !== null) {
      state.set(key, current);
      continue;
    }

    const fragments = [
      ...current.fragments.filter(
        (f) =>
          f.file !== hit.file ||
          f.start !== hit.span.start ||
          f.end !== hit.span.end
      ),
      { ...hit.span, at: hit.at, file: hit.file },
    ];

    if (
      qualifies(
        hit,
        fragments.filter((f) => f.file === hit.file)
      )
    ) {
      downloads.push(hit);
      state.set(key, { countedAt: hit.at, fragments: [] });
    } else {
      state.set(key, { countedAt: null, fragments });
    }
  }

  const sessions = new Map<string, Session>();

  for (const [key, stored] of state) {
    const current = activeAt(stored, cutoff);

    if (current.countedAt !== null || current.fragments.length > 0) {
      sessions.set(key, current);
    }
  }

  return { downloads, sessions: sorted(sessions) };
};

export const sumDaily = (
  prior: Daily | null,
  hits: readonly AudioHit[]
): Daily => {
  const group = (by: Dimension) => {
    const counts = new Map(prior?.[by]);

    for (const hit of hits) {
      const value = by === "day" ? utcDay(hit.at) : hit[by];
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }

    return sorted(counts);
  };

  return {
    downloads: (prior?.downloads ?? 0) + hits.length,
    episode: group("episode"),
    day: group("day"),
    app: group("app"),
    device: group("device"),
    country: group("country"),
  };
};
