import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import { verifyFeed } from "../src/verify.ts";

const base = "https://podcasts.example.test";

const feedUrl = `${base}/shows/example/feed.xml`;

const coverUrl = `${base}/cover`;

const audioUrl = `${base}/audio`;

const guestUrl = `${base}/guest`;

const redirectTarget = "https://outside.example.test/";

const requestUrl = (input: string | URL | Request) =>
  input instanceof Request ? input.url : String(input);

const feed = (
  cover = coverUrl,
  audio = audioUrl,
  guest = guestUrl
) => `<?xml version="1.0"?>
<rss version="2.0" xmlns:itunes="https://example.test/itunes" xmlns:atom="https://example.test/atom" xmlns:podcast="https://example.test/podcast">
<channel><title>Example</title><description>A show</description><language>en</language>
<itunes:image href="${cover}"/><itunes:category/><itunes:explicit>no</itunes:explicit>
<link>${base}</link><itunes:author>Example</itunes:author><itunes:owner/><itunes:type>episodic</itunes:type>
<atom:link/><podcast:guid>show</podcast:guid><podcast:locked>yes</podcast:locked>
<item><title>Example</title><enclosure url="${audio}" length="4" type="audio/mpeg"/>
<guid>episode</guid><pubDate>Sat, 01 Aug 2026 00:00:00 GMT</pubDate><podcast:person img="${guest}">Guest</podcast:person></item>
</channel></rss>`;

const runtime = Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer);

const rss = (xml: string) =>
  new Response(xml, {
    headers: { "content-type": "application/rss+xml; charset=utf-8" },
  });

const artwork = Effect.fn("test.artwork")(function* makeArtwork(
  size: string,
  codec: "png" | "mjpeg"
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const chunks = yield* spawner
    .spawn(
      ChildProcess.make("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        `color=black:s=${size}`,
        "-frames:v",
        "1",
        "-c:v",
        codec,
        "-threads",
        "1",
        "-f",
        "image2pipe",
        "pipe:1",
      ])
    )
    .pipe(
      Effect.map((handle) => handle.stdout),
      Stream.unwrap,
      Stream.runCollect
    );

  return Uint8Array.from(chunks.flatMap((chunk) => [...chunk]));
});

it.effect(
  "verifies direct feed and media responses with real PNG and JPEG artwork probes",
  () =>
    Effect.gen(function* verifyMedia() {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const probe = {
        ...spawner,
        string: (command: ChildProcess.Command) =>
          ChildProcess.isStandardCommand(command) &&
          command.args.at(-1) === audioUrl
            ? Effect.succeed("12.5")
            : spawner.string(command),
      };

      for (const sample of [
        {
          codec: "png",
          size: "1400x1400",
          type: "image/png",
          status: 200,
          error: null,
        },
        {
          codec: "mjpeg",
          size: "3000x3000",
          type: "image/jpeg",
          status: 206,
          error: null,
        },
        {
          codec: "png",
          size: "1400x1500",
          type: "image/png",
          status: 200,
          error: "1400×1500",
        },
        {
          codec: "png",
          size: "1200x1200",
          type: "image/png",
          status: 200,
          error: "1200×1200",
        },
        {
          codec: "png",
          size: "1400x1400",
          type: "image/jpeg",
          status: 200,
          error: "matching JPEG or PNG",
        },
      ] as const) {
        const cover = yield* artwork(sample.size, sample.codec);

        const request: typeof fetch = (input, init) => {
          expect(init?.redirect).toBe("manual");
          const headers = new Headers(init?.headers);

          switch (requestUrl(input)) {
            case feedUrl: {
              return Promise.resolve(rss(feed()));
            }

            case coverUrl: {
              expect(headers.get("range")).toBe("bytes=0-");

              return Promise.resolve(
                new Response(cover, {
                  status: sample.status,
                  headers: { "content-type": sample.type },
                })
              );
            }

            case guestUrl: {
              expect(headers.get("range")).toBe("bytes=0-0");

              return Promise.resolve(
                new Response(cover.subarray(0, 1), {
                  status: 206,
                  headers: { "content-type": "image/png" },
                })
              );
            }

            case audioUrl: {
              if (init?.method === "HEAD") {
                return Promise.resolve(
                  new Response(null, {
                    headers: {
                      "content-length": "4",
                      "content-type": "audio/mpeg",
                      "accept-ranges": "bytes",
                    },
                  })
                );
              }

              expect(headers.get("range")).toBe("bytes=0-1023");

              return Promise.resolve(
                new Response("tone", {
                  status: sample.status,
                  headers: { "content-range": "bytes 0-3/4" },
                })
              );
            }

            default: {
              throw new Error("Unexpected HTTP request");
            }
          }
        };

        const result = yield* verifyFeed(base, "example").pipe(
          Effect.provideService(FetchHttpClient.Fetch, request),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, probe),
          Effect.result
        );

        if (sample.error === null) {
          const success = Result.getOrThrow(result);
          expect(success).toMatchObject({
            feed: feedUrl,
            items: 1,
            enclosures: [{ duration: 12.5 }],
          });
        } else {
          expect(Result.isFailure(result) && result.failure.message).toContain(
            sample.error
          );
        }
      }
    }).pipe(Effect.provide(runtime))
);

it.effect(
  "rejects foreign URLs without fetching them and rejects redirects and wrong feed types",
  () =>
    Effect.gen(function* rejectMedia() {
      for (const sample of [
        {
          response: rss(feed(redirectTarget, redirectTarget, redirectTarget)),
          problems: ["enclosure 1 must use", "image 1 must use"],
        },
        {
          response: new Response(null, {
            status: 302,
            headers: { location: redirectTarget },
          }),
          problems: ["answered 302"],
        },
        {
          response: new Response(feed(), {
            headers: { "content-type": "application/rss+xml-private" },
          }),
          problems: ["not application/rss+xml"],
        },
      ]) {
        const request: typeof fetch = (input, init) => {
          expect(requestUrl(input)).toBe(feedUrl);
          expect(init?.redirect).toBe("manual");

          return Promise.resolve(sample.response);
        };

        const result = yield* verifyFeed(base, "example").pipe(
          Effect.provideService(FetchHttpClient.Fetch, request),
          Effect.result
        );

        for (const problem of sample.problems) {
          expect(Result.isFailure(result) && result.failure.message).toContain(
            problem
          );
        }
      }
    }).pipe(Effect.provide(runtime))
);
