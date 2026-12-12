import { ShowSlug } from "@ratcast/domain/Podcast/Podcast.id";
import { Companion } from "@ratcast/reader/Library";
import { Argument, Command, Flag } from "effect/cli";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { RatcastRefused } from "./client.ts";
import { trimBase } from "./guid.ts";
import { bytesHash, ImportRefused } from "./import.ts";

const limit = 4 * 1024 * 1024;

const decode = Schema.decodeOption(Schema.fromJsonString(Companion), {
  onExcessProperty: "error",
});

const receipt = Schema.decodeOption(
  Schema.fromJsonString(Schema.Struct({ sha256: Schema.String }))
);

const read = Effect.fn("Ratcast.readCompanion")(function* read(
  file: string,
  slug: string
) {
  if (!Schema.is(ShowSlug)(slug)) {
    return yield* new ImportRefused({
      reason: "show-slug",
      message: "Invalid show slug.",
    });
  }

  const fs = yield* FileSystem.FileSystem;
  const stat = yield* fs.stat(file);

  if (stat.type !== "File" || stat.size <= 0n || stat.size > BigInt(limit)) {
    return yield* new ImportRefused({
      reason: "reader-size",
      message: "Expected a non-empty reader JSON file up to 4 MiB.",
    });
  }

  const bytes = yield* fs.readFile(file);

  if (bytes.byteLength > limit) {
    return yield* new ImportRefused({
      reason: "reader-size",
      message: "Reader JSON exceeds 4 MiB.",
    });
  }

  const text = yield* Effect.try({
    try: () =>
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
    catch: () =>
      new ImportRefused({
        reason: "reader-encoding",
        message: "Expected UTF-8 reader JSON.",
      }),
  });

  const companion = decode(text);

  if (Option.isNone(companion)) {
    return yield* new ImportRefused({
      reason: "reader-schema",
      message: "Invalid reader companion JSON.",
    });
  }

  if (companion.value.slug !== slug) {
    return yield* new ImportRefused({
      reason: "reader-show",
      message: "The reader companion belongs to a different show.",
    });
  }

  return bytes;
});

export const uploadReader = Command.make(
  "upload-reader",
  {
    url: Flag.String("url").pipe(
      Flag.withFallbackConfig(Config.String("RATCAST_URL"))
    ),
    token: Flag.Redacted("token").pipe(
      Flag.withFallbackConfig(Config.Redacted("RATCAST_OPERATOR_TOKEN"))
    ),
    slug: Argument.String("slug"),
    file: Argument.Path("file", { pathType: "file", mustExist: true }),
  },
  ({ url, token, slug, file }) =>
    Effect.gen(function* uploadReaderCommand() {
      const bytes = yield* read(file, slug);
      const expected = yield* bytesHash(bytes);
      const client = yield* HttpClient.HttpClient;

      const request = HttpClientRequest.put(
        `${trimBase(url)}/admin/reader/${slug}`
      ).pipe(
        HttpClientRequest.bearerToken(token),
        HttpClientRequest.bodyUint8Array(bytes, "application/json")
      );

      const response = yield* client.execute(request).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, {
          redirect: "manual",
        })
      );

      const { status } = response;

      if (status !== 200) {
        return yield* new RatcastRefused({
          status,
          message: `Reader upload failed with HTTP ${status}.`,
        });
      }

      const result = receipt(yield* response.text);

      if (Option.isNone(result)) {
        return yield* new RatcastRefused({
          status,
          message: "Invalid receipt for reader upload.",
        });
      }

      const { sha256 } = result.value;

      if (sha256 !== expected) {
        return yield* new RatcastRefused({
          status,
          message: "Reader receipt does not match the file's SHA-256.",
        });
      }

      return yield* Console.log(JSON.stringify({ sha256 }, null, 2));
    })
).pipe(
  Command.withDescription(
    "Upload reviewed reader JSON for a show and verify its SHA-256"
  )
);
