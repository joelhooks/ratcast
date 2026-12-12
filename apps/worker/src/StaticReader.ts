import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { constUndefined } from "effect/Function";
import * as HttpResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { R2 } from "./PrivateBucket.ts";

export const ReaderVersion = Context.Reference<string | undefined>(
  "Ratcast/ReaderVersion",
  { defaultValue: constUndefined }
);

const tag = "ratcast-reader";

const File = Schema.Struct({
  headers: Schema.Record(Schema.String, Schema.String),
  body: Schema.String,
});

const DocumentSchema = Schema.Record(Schema.String, File);

export type Documents = typeof DocumentSchema.Type;

const decode = Schema.decodeOption(Schema.fromJsonString(DocumentSchema));

export const serialize = Effect.fn("Reader.serialize")(function* serialize(
  documents: Documents
) {
  const source = Response.json(documents);

  if (!source.body) {
    return yield* Effect.die("Empty reader");
  }

  const compressed = source.body.pipeThrough(new CompressionStream("gzip"));

  return yield* Effect.tryPromise(() => new Response(compressed).arrayBuffer());
});

export const deserialize = (bytes: ArrayBuffer) =>
  Effect.tryPromise(() => {
    const stream = new Response(bytes).body?.pipeThrough(
      new DecompressionStream("gzip")
    );

    return new Response(stream).text();
  }).pipe(Effect.map(decode), Effect.map(Option.getOrUndefined));

export const saveDocument = Effect.fn("Reader.saveDocument")(
  function* saveDocument(response: HttpResponse.HttpServerResponse) {
    const web = HttpResponse.toWeb(response);
    const headers = Object.fromEntries(web.headers);
    delete headers["content-length"];

    return { headers, body: yield* Effect.promise(() => web.text()) };
  }
);

export const staticResponse = (
  documents: Documents,
  key: string,
  head: boolean,
  gzip: boolean
): HttpResponse.HttpServerResponse | undefined => {
  const file = documents[key];

  if (!file) {
    return undefined;
  }

  const type = file.headers["content-type"] ?? "";
  const image = type.startsWith("image/");

  const freshness =
    image || key === "/reader.js"
      ? "public, max-age=300"
      : file.headers["cache-control"];

  const base = {
    ...file.headers,
    "x-ratcast-cache": "static",
    "cache-tag": tag,
    "cache-control": `${freshness}, s-maxage=300, stale-while-revalidate=60`,
  };

  const varied = type.startsWith("text/html")
    ? { ...base, vary: "Accept, Accept-Encoding" }
    : base;

  const headers =
    gzip && type.startsWith("text/html")
      ? { ...varied, "content-encoding": "gzip" }
      : varied;

  if (head) {
    return HttpResponse.empty({ status: 200, headers });
  }

  if (!image) {
    return HttpResponse.text(file.body, { headers });
  }

  return HttpResponse.uint8Array(
    Uint8Array.from(atob(file.body), (c) => c.codePointAt(0) ?? 0),
    { headers }
  );
};

interface LocalCopy {
  readonly etag: string;
  readonly files: Documents;
  readonly checked: number;
}

export const staticReader = (bucket: R2, slug: string, version: string) => {
  const key = `reader/${slug}/static.json.gz`;
  let local: LocalCopy | undefined;

  const load = Effect.fn("Reader.loadStatic")(
    function* load(now: number) {
      const previous = local;

      const file = yield* Effect.tryPromise(() =>
        previous
          ? bucket.get(key, { onlyIf: { etagDoesNotMatch: previous.etag } })
          : bucket.get(key)
      );

      if (!file || file.customMetadata?.version !== version) {
        if (local === previous) {
          local = undefined;
        }

        return null;
      }

      const files =
        "body" in file
          ? yield* deserialize(
              yield* Effect.tryPromise(() => file.arrayBuffer())
            )
          : previous?.files;

      if (files && local === previous) {
        local = { checked: now, files, etag: file.etag };
      }

      return files;
    },
    Effect.catchCause(() =>
      Effect.logWarning("Static reader unavailable").pipe(
        Effect.map(constUndefined)
      )
    )
  );

  const read = Effect.fn("Reader.readStatic")(function* read() {
    const now = yield* Clock.currentTimeMillis;
    const copy = local;

    if (!copy || now - copy.checked > 60_000) {
      return yield* load(now);
    }

    if (now - copy.checked > 15_000) {
      yield* Cloudflare.waitUntil(load(now));
    }

    return copy.files;
  });

  const publish = Effect.fn("Reader.publishStatic")(function* publish(
    revision: string,
    render: Effect.Effect<Documents>
  ) {
    const previous = yield* Effect.tryPromise(() => bucket.head(key));

    if (
      previous?.customMetadata?.version === version &&
      previous.customMetadata.revision === revision
    ) {
      return;
    }

    const files = yield* render;
    const bytes = yield* serialize(files);

    const written = yield* Effect.tryPromise(() =>
      bucket.put(key, bytes, {
        onlyIf: previous
          ? { etagMatches: previous.etag }
          : { etagDoesNotMatch: "*" },
        customMetadata: { revision, version },
      })
    );

    if (written) {
      local = {
        files,
        etag: written.etag,
        checked: yield* Clock.currentTimeMillis,
      };
      const context = yield* Cloudflare.WorkerExecutionContext;
      yield* context.cache
        .purge({ tags: [tag] })
        .pipe(
          Effect.catchTag("CachePurgeError", () =>
            Effect.logWarning(
              "Reader cache purge failed. Entries will expire by TTL."
            )
          )
        );
      yield* Effect.logInfo(
        "Published static reader",
        Object.keys(files).length,
        bytes.byteLength
      );
    }
  });

  return { read, publish };
};
