import { it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { expect } from "vitest";

import { configuredPublishers } from "../src/Announce.ts";

const configured = (config: Record<string, string>) =>
  configuredPublishers.pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown(config)
    )
  );

it.effect(
  "defaults off, rejects invalid flags, and disables only unconfigured Podping",
  () =>
    Effect.gen(function* config() {
      expect(yield* configured({})).toEqual([]);
      expect(
        yield* configured({ RATCAST_ANNOUNCE_PODPING: "invalid" })
      ).toEqual([]);

      const publishers = yield* configured({
        RATCAST_ANNOUNCE_PODPING: "true",
        RATCAST_ANNOUNCE_PODCAST_INDEX: "true",
      });

      expect(publishers.map(({ name }) => name)).toEqual(["podcast-index"]);
    })
);

it.effect(
  "the configured adapters send the documented GET requests and reject redirects",
  () =>
    Effect.gen(function* notify() {
      const publishers = yield* configured({
        RATCAST_ANNOUNCE_PODCAST_INDEX: "true",
        RATCAST_ANNOUNCE_PODPING: "true",
        RATCAST_PODPING_TOKEN: "example-test-value",
      });

      const feed = "https://feeds.example.test/show.xml?a=b&c=d";
      const sent = [];

      for (const publisher of publishers) {
        sent.push(
          yield* publisher.send(feed).pipe(
            Effect.provideService(FetchHttpClient.Fetch, (input, init) => {
              const request = new Request(input, init);
              const url = new URL(request.url);
              expect(request.method).toBe("GET");
              expect(request.redirect).toBe("error");
              expect(request.headers.get("user-agent")).toBe("Ratcast/0.1");
              expect(url.searchParams.get("url")).toBe(feed);

              if (publisher.name === "podcast-index") {
                expect(url.origin + url.pathname).toBe(
                  "https://api.podcastindex.org/api/1.0/hub/pubnotify"
                );
                expect(request.headers.has("authorization")).toBe(false);
                expect(url.searchParams.size).toBe(1);

                return Promise.resolve(new Response(null, { status: 204 }));
              }

              expect(url.origin + url.pathname).toBe("https://podping.cloud/");
              expect(request.headers.get("authorization")).toBe(
                "example-test-value"
              );
              expect(url.searchParams.get("reason")).toBe("update");
              expect(url.searchParams.get("medium")).toBe("podcast");

              return Promise.resolve(new Response(null, { status: 302 }));
            })
          )
        );
      }

      expect(sent).toEqual([true, false]);
    })
);
