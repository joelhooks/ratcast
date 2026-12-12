import type { Library } from "@ratcast/reader/Types";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const preview = Schema.is(
  Schema.String.check(
    Schema.isPattern(
      /^https:\/\/image\.mux\.com\/[A-Za-z0-9]{12,128}\/thumbnail\.webp\?time=\d+&width=960$/u
    )
  )
);

const limit = 32 * 1024;

const frame = Effect.fn("Poster.frame")(
  function* frame(source: string) {
    const url = new URL(source);
    url.searchParams.set("width", "768");
    const response = yield* HttpClient.get(url);
    const size = Number(response.headers["content-length"]);

    if (
      response.status !== 200 ||
      response.headers["content-type"] !== "image/webp" ||
      !(size > 12 && size <= limit)
    ) {
      return Option.none<string>();
    }

    const bytes = new Uint8Array(yield* response.arrayBuffer);
    const signature = new TextDecoder().decode(bytes.subarray(0, 12));

    if (
      bytes.length !== size ||
      !signature.startsWith("RIFF") ||
      !signature.endsWith("WEBP")
    ) {
      return Option.none<string>();
    }

    return Option.some(`data:image/webp;base64,${Base64.encode(bytes)}`);
  },
  Effect.timeout("4 seconds"),
  Effect.orElseSucceed(Option.none<string>)
);

export const posters = Effect.fn("Poster.forLibrary")(function* posters(
  library: Library
) {
  const sources = library.pages.flatMap((page) => {
    const url = page.recordings[0]?.watch?.preview;

    return page.kind === "episode" && preview(url) ? [url] : [];
  });

  const jobs = [...new Set(sources)].map((url) =>
    frame(url).pipe(Effect.map((data) => [url, data] as const))
  );

  const pairs = yield* Effect.all(jobs, { concurrency: 4 }).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" })
  );

  const frames = new Map(
    pairs.flatMap(([url, data]) =>
      Option.isSome(data) ? [[url, data.value] as const] : []
    )
  );

  if (frames.size < pairs.length) {
    yield* Effect.logWarning(
      "Using external poster fallback",
      pairs.length - frames.size
    );
  }

  return frames;
});
