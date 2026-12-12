import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Command } from "effect/cli";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";

import { bytesHash } from "../src/import.ts";
import { uploadReader } from "../src/reader-upload.ts";

const runtime = Layer.mergeAll(
  NodeServices.layer,
  FetchHttpClient.layer,
  Digest.layerWebCrypto
);

const run = Command.runWith(uploadReader, { version: "0.1.0" });

const origin = "https://radio.example.test";

const args = (file: string) => [
  "talks",
  file,
  "--url",
  `${origin}/`,
  "--token",
  "example-token",
];

const data = `${JSON.stringify(
  {
    slug: "talks",
    podcastGuid: "4aace6e5-b3bf-42b4-b368-6fc4ec7f58d2",
    episodes: [],
  },
  null,
  2
)}\n`;

it.effect(
  "uploads original JSON bytes to the requested show and verifies the receipt",
  () =>
    Effect.gen(function* verifyReceipt() {
      const fs = yield* FileSystem.FileSystem;
      const file = yield* fs.makeTempFileScoped();
      const bytes = new TextEncoder().encode(data);

      yield* fs.writeFile(file, bytes);

      const digest = yield* bytesHash(bytes);
      const requests: string[] = [];

      for (const sha256 of [digest, "0".repeat(64)]) {
        const request: typeof fetch = (input, init) => {
          requests.push(input instanceof Request ? input.url : String(input));

          const headers = new Headers(init?.headers);
          expect(headers.get("content-type")).toBe("application/json");
          expect(headers.get("authorization")).toBe("Bearer example-token");
          expect(init?.method).toBe("PUT");
          expect(init?.redirect).toBe("manual");
          expect(
            init?.body instanceof Uint8Array &&
              new TextDecoder().decode(init.body)
          ).toEqual(data);

          return Promise.resolve(Response.json({ sha256 }));
        };

        const result = yield* run(args(file)).pipe(
          Effect.provideService(FetchHttpClient.Fetch, request),
          Effect.result
        );

        if (sha256 === digest) {
          Result.getOrThrow(result);
        } else {
          expect(Result.isFailure(result)).toBe(true);
        }
      }

      expect(requests).toEqual(
        Array.from({ length: 2 }, () => `${origin}/admin/reader/talks`)
      );
    }).pipe(Effect.provide(runtime))
);

it.effect(
  "refuses mismatched, oversized and invalid companions before sending a request",
  () =>
    Effect.gen(function* refuseInvalid() {
      const fs = yield* FileSystem.FileSystem;
      const file = yield* fs.makeTempFileScoped();
      const requests: string[] = [];

      const request: typeof fetch = () => {
        requests.push("sent");

        return Promise.resolve(new Response(null, { status: 403 }));
      };

      for (const text of [
        data.replace("talks", "other"),
        "bad",
        data + " ".repeat(4 * 1024 * 1024),
      ]) {
        yield* fs.writeFileString(file, text);

        const result = yield* run(args(file)).pipe(
          Effect.provideService(FetchHttpClient.Fetch, request),
          Effect.result
        );

        expect(Result.isFailure(result)).toBe(true);
      }

      expect(requests).toEqual([]);
    }).pipe(Effect.provide(runtime))
);
