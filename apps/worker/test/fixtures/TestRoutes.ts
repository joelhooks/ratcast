import * as Cloudflare from "@alchemy.run/cloudflare";
import type { Json } from "@ratcast/cli/client";
import { grantLedger } from "@ratcast/domain/Grant/Grant.values";
import { Podcast } from "@ratcast/domain/Podcast/Podcast.aggregate";
import { ShowSlug } from "@ratcast/domain/Podcast/Podcast.id";
import type { PodcastState } from "@ratcast/domain/Podcast/PodcastState";
import { Snapshot } from "@ratcast/domain/Podcast/Values";
import { PublishRelease } from "@ratcast/domain/Publishing/PublishRelease.saga";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { Route } from "../../src/App.ts";
import { feedObjectKey } from "../../src/Keys.ts";
import { PrivateObjects } from "../../src/PrivateBucket.ts";
import { releaseObjectsWith } from "../../src/R2ReleaseObjects.ts";
import { callsPrefix, faultPrefix } from "./TestReleaseObjects.ts";

const isSlug = Schema.is(ShowSlug);

const json = (value: Json | typeof PodcastState.Type) =>
  Option.some(HttpServerResponse.jsonUnsafe(value));

interface ProbedAggregate {
  readonly getByName: (key: string) => {
    readonly ratcastProbe: () => Promise<Json>;
    readonly ratcastLedger: () => Promise<Json>;
  };
}

export const lateFeed = "<rss><channel><title>late</title></channel></rss>";

export const olderFeed =
  "<rss><channel><title>an older renderer wrote this</title></channel></rss>";

const encoder = new TextEncoder();

const sha256 = (text: string) =>
  Effect.promise(() =>
    crypto.subtle.digest("SHA-256", encoder.encode(text))
  ).pipe(Effect.map((digest) => Hex.encode(new Uint8Array(digest))));

export const TestRoutes = Effect.gen(function* makeTestRoutes() {
  const { bucket } = yield* PrivateObjects;
  const podcasts = yield* Podcast;
  const releases = yield* PublishRelease;
  const objects = releaseObjectsWith(bucket);
  const env = yield* Cloudflare.WorkerEnvironment;

  const probe = (slug: string) =>
    Effect.tryPromise(() => {
      // SAFETY: the fault harness adds ratcastProbe to the aggregate's Durable Object; an unpatched bundle rejects the call and the probe answers null.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- WorkerEnvironment is untyped; this namespace is the Podcast aggregate's Durable Object binding.
      const namespace = env["Ratcast.PodcastAggregate"] as ProbedAggregate;

      return namespace.getByName(slug).ratcastProbe();
    }).pipe(Effect.orElseSucceed(() => null));

  const audit = (
    namespaceName: "Ratcast.GrantAggregate" | "Ratcast.PodcastAggregate",
    key: string
  ) =>
    Effect.promise(() => {
      // SAFETY: the test-only fault harness adds ratcastLedger to the deployed Durable Object class.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- WorkerEnvironment is untyped; only test namespace names can reach this audit seam.
      const namespace = env[namespaceName] as ProbedAggregate;

      return namespace.getByName(key).ratcastLedger();
    });

  const calls = Effect.fn("Test.calls")(function* calls(slug: string) {
    const listed = yield* Effect.promise(() =>
      bucket.list({ prefix: `${callsPrefix}${slug}/` })
    );

    const counts: Record<string, number> = {};

    for (const object of listed.objects) {
      const operation = object.key.split("/")[3] ?? "";
      counts[operation] = (counts[operation] ?? 0) + 1;
    }

    return counts;
  });

  const latePut = Effect.fn("Test.latePut")(function* latePut(
    request: HttpServerRequest.HttpServerRequest
  ) {
    const snapshot = yield* Schema.decodeEffect(
      Schema.fromJsonString(Snapshot)
    )(yield* request.text);

    const replay = yield* objects.putFeed({ snapshot });

    yield* Effect.promise(() =>
      bucket.put(feedObjectKey(snapshot.slug, snapshot.generation), lateFeed)
    );

    return { adapterWritten: replay.written, overwritten: true };
  });

  const plantFeed = Effect.fn("Test.plantFeed")(function* plantFeed(
    slug: string,
    mode: string
  ) {
    const recorded = yield* sha256(
      mode === "corrupt" ? "not these bytes" : olderFeed
    );

    yield* Effect.promise(() =>
      bucket.put(feedObjectKey(slug, 1), olderFeed, {
        httpMetadata: { contentType: "application/rss+xml" },
        customMetadata: {
          generation: "1",
          sha256: recorded,
          size: String(encoder.encode(olderFeed).byteLength),
        },
      })
    );

    return { planted: mode };
  });

  const toggle = (method: string, key: string) =>
    method === "DELETE"
      ? Effect.promise(() => bucket.delete(key))
      : Effect.promise(() => bucket.put(key, "")).pipe(Effect.asVoid);

  const countAnnounces = (name: string) =>
    Effect.gen(function* countAttempts() {
      const item = yield* Effect.promise(() =>
        bucket.get(`test-announce/${name}`)
      );

      return item === null
        ? 0
        : Number(yield* Effect.promise(() => item.text()));
    });

  const announcements = Effect.gen(function* readAttempts() {
    return json({
      index: yield* countAnnounces("podcast-index"),
      podping: yield* countAnnounces("podping"),
    });
  });

  const route: Route = (
    request: HttpServerRequest.HttpServerRequest,
    path: string
  ) =>
    Effect.gen(function* testRoute() {
      const [, scope, operation, slug = "", extra = ""] = path.split("/");

      if (scope !== "__test" || !isSlug(slug)) {
        return Option.none();
      }

      if (
        operation === "audit" &&
        request.headers.authorization === "Bearer synthetic-test-token"
      ) {
        return json(
          yield* slug === "grants"
            ? audit("Ratcast.GrantAggregate", grantLedger)
            : audit("Ratcast.PodcastAggregate", slug)
        );
      }

      if (operation === "state") {
        return json(yield* podcasts.get(slug));
      }

      if (operation === "probe") {
        return json(yield* probe(slug));
      }

      if (operation === "saga") {
        const status = yield* releases.get(`${slug}/${extra}/1`).status;

        return json({ status: status._tag });
      }

      if (operation === "calls") {
        return json(yield* calls(slug));
      }

      if (operation === "fault" && (extra === "fail-put" || extra === "hold")) {
        yield* toggle(request.method, `${faultPrefix}${slug}/${extra}`);

        return json({ fault: extra, on: request.method !== "DELETE" });
      }

      if (
        operation === "plant-feed" &&
        (extra === "older-renderer" || extra === "corrupt")
      ) {
        return json(yield* plantFeed(slug, extra));
      }

      if (operation === "late-put" && request.method === "POST") {
        return json(yield* latePut(request));
      }

      return Option.none();
    }).pipe(Effect.orDie);

  const withAnnounce: Route = (request, path) =>
    path === "/__test/announce/announce" ? announcements : route(request, path);

  return withAnnounce;
});
