import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import type { Json } from "@ratcast/cli/client";
import { PodcastState } from "@ratcast/domain/Podcast/PodcastState";
import type { Snapshot } from "@ratcast/domain/Podcast/Values";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type { HttpMethod } from "effect/http/HttpMethod";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export const token = "synthetic-test-token";

export const auth = { authorization: `Bearer ${token}` };

export const harness = (name: string) =>
  Test.make({
    dev: true,
    providers: Layer.mergeAll(
      Cloudflare.providers(),
      DomainCloudflare.providers()
    ),
    sidecar: false,
    stage: `ratcast_${name}_${process.pid}`,
  });

export const tokenConfig = ConfigProvider.fromUnknown({
  RATCAST_OPERATOR_TOKEN: token,
});

export interface CallOptions {
  readonly method?: HttpMethod;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: Uint8Array;
}

const encoder = new TextEncoder();

export const jsonBody = (value: Json) => encoder.encode(JSON.stringify(value));

const jsonHeaders = (headers: Readonly<Record<string, string>>) => ({
  ...headers,
  "content-type": "application/json",
});

export const call = (url: string, path: string, options: CallOptions = {}) =>
  Effect.gen(function* calling() {
    const client = yield* HttpClient.HttpClient;
    const headers = options.headers ?? {};

    const base = HttpClientRequest.make(options.method ?? "GET")(
      new URL(path, url),
      { headers }
    );

    const request =
      options.body === undefined
        ? base
        : HttpClientRequest.bodyUint8Array(
            options.body,
            headers["content-type"] ?? "application/octet-stream"
          )(base);

    const response = yield* client.execute(request);
    const buffer = yield* response.arrayBuffer;

    return {
      status: response.status,
      headers: response.headers,
      text: new TextDecoder().decode(buffer),
      bytes: buffer.byteLength,
    };
  }).pipe(Effect.orDie, Effect.provide(FetchHttpClient.layer));

export const waitFor = <A, E, R>(
  label: string,
  read: Effect.Effect<A, E, R>,
  predicate: (value: A) => boolean,
  deadlineMs: number
) =>
  Effect.gen(function* polling() {
    const start = yield* Clock.currentTimeMillis;

    for (;;) {
      const value = yield* read;

      if (predicate(value)) {
        return value;
      }

      if ((yield* Clock.currentTimeMillis) - start >= deadlineMs) {
        return yield* Effect.die(
          new Error(
            `${label}: not reached within ${deadlineMs} ms; last ${JSON.stringify(value)}`
          )
        );
      }

      yield* Effect.sleep("200 millis");
    }
  });

const decodeState = Schema.decodeEffect(Schema.fromJsonString(PodcastState));

export const Probe = Schema.NullOr(
  Schema.Struct({
    c3: Schema.NullOr(Schema.String),
    c4: Schema.NullOr(Schema.String),
    commit: Schema.NullOr(Schema.String),
    exhausted: Schema.NullOr(Schema.String),
    lease: Schema.NullOr(Schema.Finite),
    outbox: Schema.Array(Schema.String),
    armed: Schema.Array(
      Schema.Tuple([
        Schema.String,
        Schema.Struct({ commandId: Schema.String, at: Schema.Finite }),
      ])
    ),
    scheduled: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  })
);

const decodeProbe = Schema.decodeEffect(Schema.fromJsonString(Probe));

const decodeCounts = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Int))
);

export const settingsFor = (slug: string, base: string) => ({
  title: `Ratcast ${slug}`,
  description: `Synthetic show ${slug}.`,
  author: "Ratcast Tests",
  ownerName: "Ratcast Tests",
  ownerEmail: ["ratcast", "example.com"].join(String.fromCodePoint(64)),
  language: "en",
  category: "Technology",
  subcategory: null,
  explicit: false,
  type: "episodic",
  coverKey: "cover.png",
  coverType: "image/png",
  podcastGuid: "6f1c4f0e-3b5a-5d8e-9c1a-2b7e4d9f0a11",
  publicBase: base.replace(/\/+$/u, ""),
});

export const episodeFor = (id: string, length: number) => ({
  id,
  guid: `ratcast:test:${id}`,
  title: `Episode ${id}`,
  notes: `Notes for ${id}.`,
  audioKey: `episodes/${id}.mp3`,
  audioType: "audio/mpeg",
  length,
  duration: 30,
  explicit: false,
  type: "full",
});

export const ratcast = (url: string) => {
  const command = (
    name: string,
    slug: string,
    commandId: string,
    input: Json
  ) =>
    call(url, `/api/${name}`, {
      method: "POST",
      headers: jsonHeaders(auth),
      body: jsonBody({ target: slug, commandId, input }),
    });

  const upload = (
    slug: string,
    key: string,
    type: string,
    size: number,
    duration?: number
  ) =>
    call(url, `/admin/media/${slug}/${key}`, {
      method: "PUT",
      headers: {
        ...auth,
        "content-type": type,
        ...(duration === undefined
          ? undefined
          : { "x-ratcast-duration": String(duration) }),
      },
      body: new Uint8Array(size).map((_, index) => index % 251),
    });

  const state = (slug: string) =>
    call(url, `/__test/state/${slug}`).pipe(
      Effect.flatMap((reply) => decodeState(reply.text)),
      Effect.orDie
    );

  const calls = (slug: string) =>
    call(url, `/__test/calls/${slug}`).pipe(
      Effect.flatMap((reply) => decodeCounts(reply.text)),
      Effect.orDie
    );

  const fault = (slug: string, kind: "fail-put" | "hold", on: boolean) =>
    call(url, `/__test/fault/${slug}/${kind}`, {
      method: on ? "PUT" : "DELETE",
    });

  const seed = (slug: string, episodes: readonly string[], audioSize = 4096) =>
    Effect.gen(function* seeding() {
      const created = yield* command("CreateShow", slug, `create-${slug}`, {
        settings: settingsFor(slug, url),
      });

      const cover = yield* upload(slug, "cover.png", "image/png", 512);

      // @effect-diagnostics-next-line allOfMapToForEach:off -- unicorn/no-array-for-each reads Effect.forEach's callback as an Array#forEach thisArg.
      const audio = yield* Effect.all(
        episodes.map((id) =>
          upload(slug, `episodes/${id}.mp3`, "audio/mpeg", audioSize, 30)
        )
      );

      // @effect-diagnostics-next-line allOfMapToForEach:off -- unicorn/no-array-for-each reads Effect.forEach's callback as an Array#forEach thisArg.
      const drafts = yield* Effect.all(
        episodes.map((id) =>
          command("PutEpisode", slug, `episode-${slug}-${id}`, {
            episode: episodeFor(id, audioSize),
          })
        )
      );

      return [created, cover, ...audio, ...drafts].map((reply) => reply.status);
    });

  return {
    url,
    call: (path: string, options?: CallOptions) => call(url, path, options),
    command,
    upload,
    state,
    calls,
    fault,
    seed,
    probe: (slug: string) =>
      call(url, `/__test/probe/${slug}`).pipe(
        Effect.flatMap((reply) => decodeProbe(reply.text)),
        Effect.orDie
      ),
    reconcile: () =>
      call(url, "/admin/reconcile", { method: "POST", headers: auth }),
    latePut: (slug: string, snapshot: typeof Snapshot.Type) =>
      call(url, `/__test/late-put/${slug}`, {
        method: "POST",
        headers: jsonHeaders({}),
        body: encoder.encode(JSON.stringify(snapshot)),
      }),
  };
};
