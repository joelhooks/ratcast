import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { day, transferThreshold } from "./Counting.ts";
import type { RawHit } from "./Counting.ts";
import agents from "./opawg.json" with { type: "json" };

export const statsKeyName = "RATCAST_STATS_KEY";

export const statsKeyConfig = Config.option(Config.Redacted(statsKeyName));

const compile = (
  entries: readonly { name: string; pattern: string; category?: string }[]
) =>
  entries.map(({ name, pattern, category }) => ({
    name,
    category,
    match: new RegExp(pattern, "u"),
  }));

const bots = compile(agents.bots);

const botLibraries = compile(
  agents.libraries.filter((entry) => entry.category === "bot")
);

const apps = compile(agents.apps);

const devices = compile(agents.devices);

const botKeyword =
  /bot|crawler|spider|scrapy|python-requests|^curl\b|\bwatchOS\//iu;

export const classify = (ua: string) => {
  const agent = ua.slice(0, 2048).trim();
  const matches = ({ match }: { match: RegExp }) => match.test(agent);
  const app = apps.find(matches)?.name;

  return {
    bot:
      agent === "" ||
      bots.some(matches) ||
      botLibraries.some(matches) ||
      /\bwatchOS\//iu.test(agent) ||
      (app === undefined && botKeyword.test(agent)),
    app: app ?? "Unknown",
    device: devices.find(matches)?.category ?? "Unknown",
  };
};

const ipPrefix = (ip: string) => {
  if (!ip.includes(":")) {
    return ip;
  }

  const url = URL.parse(`http://[${ip}]/`);

  if (url === null) {
    return "";
  }

  const [left = "", right] = url.hostname.slice(1, -1).split("::");
  const head = left === "" ? [] : left.split(":");
  const tail = right === undefined || right === "" ? [] : right.split(":");

  const padded =
    right === undefined
      ? head
      : [
          ...head,
          ...Array.from({ length: 8 - head.length - tail.length }, () => "0"),
          ...tail,
        ];

  return padded.slice(0, 4).join(":");
};

const encoder = new TextEncoder();

export const audienceHashes = (
  key: Redacted.Redacted,
  at: number,
  ip: string,
  ua: string
) =>
  Effect.gen(function* hashAudience() {
    const master = yield* Effect.promise(() =>
      crypto.subtle.importKey(
        "raw",
        encoder.encode(Redacted.value(key)),
        "HKDF",
        false,
        ["deriveKey"]
      )
    );

    const input = encoder.encode(JSON.stringify([ip, ua]));

    const sign = (time: number) =>
      Effect.gen(function* signMonth() {
        const month = DateTime.formatIsoDateUtc(
          DateTime.makeUnsafe(time)
        ).slice(0, 7);

        const derived = yield* Effect.promise(() =>
          crypto.subtle.deriveKey(
            {
              name: "HKDF",
              hash: "SHA-256",
              salt: encoder.encode("ratcast/stats/v1"),
              info: encoder.encode(month),
            },
            master,
            { name: "HMAC", hash: "SHA-256", length: 256 },
            false,
            ["sign"]
          )
        );

        const signature = new Uint8Array(
          yield* Effect.promise(() =>
            crypto.subtle.sign("HMAC", derived, input)
          )
        );

        return Array.from(signature, (byte) =>
          byte.toString(16).padStart(2, "0")
        ).join("");
      });

    const audience = yield* sign(at);

    return DateTime.toPartsUtc(DateTime.makeUnsafe(at)).day === 1
      ? { audience, previousAudience: yield* sign(at - day) }
      : { audience };
  });

export interface MediaAudio {
  readonly episode: string;
  readonly file: string;
  readonly size: number;
  readonly seconds: number;
  readonly headerBytes: Effect.Effect<number | null, never, RuntimeContext>;
  readonly offset: number;
}

declare const FixedLengthStream: new (
  length: number
) => TransformStream<Uint8Array, Uint8Array>;

export const observeBody = (
  response: HttpServerResponse.HttpServerResponse
) => {
  const web = HttpServerResponse.toWeb(response);

  if (web.body === null) {
    return { response, transferred: Effect.succeed(0) };
  }

  const length = Number(response.headers["content-length"]);
  const reader = web.body.getReader();
  const completed = Deferred.makeUnsafe<number>();

  const done = (bytes: number) =>
    Deferred.doneUnsafe(completed, Effect.succeed(bytes));

  let bytes = 0;

  const body = new ReadableStream<Uint8Array>(
    {
      // @effect-diagnostics-next-line asyncFunction:off -- This native stream callback cannot return an Effect.
      async pull(controller) {
        try {
          const next = await reader.read();

          if (next.done) {
            controller.close();
            done(bytes === length ? bytes : 0);
          } else {
            bytes += next.value.byteLength;
            controller.enqueue(next.value);
          }
        } catch (error) {
          done(0);
          controller.error(error);
        }
      },
      cancel() {
        done(0);

        return reader.cancel();
      },
    },
    { highWaterMark: 0 }
  );

  return {
    response: HttpServerResponse.raw(
      "FixedLengthStream" in globalThis
        ? body.pipeThrough(new FixedLengthStream(length))
        : body,
      { status: response.status, headers: response.headers }
    ),
    transferred: Deferred.await(completed),
  };
};

const geography = Schema.decodeUnknownOption(
  Schema.Struct({
    cf: Schema.Struct({
      country: Schema.String.check(Schema.isPattern(/^[A-Z]{2}$/u)),
    }),
  })
);

const countryOf = (request: HttpServerRequest.HttpServerRequest) =>
  Option.match(geography(request.source), {
    onNone: () => "Unknown",
    onSome: ({ cf }) => cf.country,
  });

export const rawHit = (options: {
  readonly key: Redacted.Redacted;
  readonly slug: string;
  readonly audio: MediaAudio | undefined;
  readonly transferred: Effect.Effect<number>;
  readonly status: number;
  readonly request: HttpServerRequest.HttpServerRequest;
}): Effect.Effect<RawHit, never, RuntimeContext> =>
  Effect.gen(function* buildHit() {
    const { key, slug, status, request, audio } = options;
    const bytes = yield* options.transferred;
    const at = yield* Clock.currentTimeMillis;
    const base = { at, slug, status };

    if (
      request.method !== "GET" ||
      (status !== 200 && status !== 206) ||
      audio === undefined ||
      bytes === 0
    ) {
      return { ...base, kind: "ignored" };
    }

    const { headers } = request;

    if (
      status === 206 &&
      audio.offset === 0 &&
      bytes === 2 &&
      headers.range?.trim() === "bytes=0-1"
    ) {
      return { ...base, kind: "metadata" };
    }

    if (status === 206 && bytes <= 2) {
      return { ...base, kind: "ignored" };
    }

    const ua = headers["user-agent"] ?? "";
    const { bot, app, device } = classify(ua);

    if (bot) {
      return { ...base, kind: "bot" };
    }

    const ip = ipPrefix(headers["cf-connecting-ip"] ?? "");

    if (ip === "") {
      return { ...base, kind: "unidentified" };
    }

    return {
      ...base,
      kind: "audio",
      episode: audio.episode,
      file: audio.file,
      ...(yield* audienceHashes(key, at, ip, ua)),
      span: {
        start: audio.offset,
        end: Math.min(audio.size, audio.offset + bytes),
      },
      ...transferThreshold(audio.size, audio.seconds, yield* audio.headerBytes),
      app,
      device,
      country: countryOf(request),
    };
  });
