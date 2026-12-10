import { Announce } from "@ratcast/domain/Publishing/Announce.external";
import { feedUrl } from "@ratcast/feed/rss";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import { PrivateObjects } from "./PrivateBucket.ts";

export interface Publisher {
  readonly name: string;
  readonly send: (url: string) => Effect.Effect<boolean>;
}

const httpNotify = (endpoint: string, url: string, authorization?: string) => {
  const request = new URL(endpoint);
  request.searchParams.set("url", url);
  const headers = new Headers({ "User-Agent": "Ratcast/0.1" });

  if (authorization !== undefined) {
    headers.set("Authorization", authorization);
    request.searchParams.set("reason", "update");
    request.searchParams.set("medium", "podcast");
  }

  return HttpClient.get(request, { headers }).pipe(
    Effect.map(({ status }) => status >= 200 && status < 300),
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.timeout("5 seconds"),
    Effect.orElseSucceed(() => false)
  );
};

export const configuredPublishers = Effect.gen(
  function* configuredPublishers() {
    const index = yield* Config.Boolean("RATCAST_ANNOUNCE_PODCAST_INDEX").pipe(
      Config.withDefault(false)
    );

    const podping = yield* Config.Boolean("RATCAST_ANNOUNCE_PODPING").pipe(
      Config.withDefault(false)
    );

    const token = yield* Config.option(
      Config.Redacted("RATCAST_PODPING_TOKEN")
    );

    const publishers: Publisher[] = [];

    if (index) {
      publishers.push({
        name: "podcast-index",
        send: (url) =>
          httpNotify("https://api.podcastindex.org/api/1.0/hub/pubnotify", url),
      });
    }

    if (podping && Option.isSome(token)) {
      const secret = token.value;
      publishers.push({
        name: "podping",
        send: (url) =>
          httpNotify("https://podping.cloud/", url, Redacted.value(secret)),
      });
    } else if (podping) {
      yield* Effect.logWarning(
        "Ratcast Podping is enabled without a token; Podping is disabled."
      );
    }

    return publishers;
  }
).pipe(
  Effect.catchCause(() =>
    Effect.logWarning(
      "Invalid Ratcast announce config; notifications disabled."
    ).pipe(Effect.as([]))
  )
);

export const announceLayer = <E, R>(
  providers: Effect.Effect<readonly Publisher[], E, R>
) =>
  Announce.toLayer(
    Effect.gen(function* makeAnnounce() {
      const { bucket } = yield* PrivateObjects;
      const publishers = yield* providers;

      return {
        committed: Effect.fn("Ratcast.announceCommitted")(function* committed({
          slug,
          generation,
          publicBase,
        }) {
          const url = feedUrl({ publicBase }, slug);

          if (publishers.length === 0 || !url.startsWith("https://")) {
            return { delivered: [] };
          }

          const delivered: string[] = [];

          for (const publisher of publishers) {
            const marker = `announcements/${slug}/${generation}/${publisher.name}`;

            const sent = yield* Effect.gen(function* sendOnce() {
              if (
                (yield* Effect.tryPromise(() => bucket.head(marker))) !== null
              ) {
                return true;
              }

              if (!(yield* publisher.send(url))) {
                return false;
              }

              yield* Effect.tryPromise(() =>
                bucket.put(marker, "sent", {
                  onlyIf: { etagDoesNotMatch: "*" },
                })
              );

              return true;
            }).pipe(Effect.catchCause(() => Effect.succeed(false)));

            if (sent) {
              delivered.push(publisher.name);
            } else {
              yield* Effect.logWarning(
                "Ratcast announcement will retry",
                publisher.name,
                slug,
                generation
              );
            }
          }

          return { delivered };
        }),
      };
    })
  );
