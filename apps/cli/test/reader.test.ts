import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { ReadFailure } from "@ratcast/reader/Capabilities";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { runRatcast } from "../src/command.ts";

const runtime = Layer.mergeAll(
  NodeServices.layer,
  FetchHttpClient.layer,
  Digest.layerWebCrypto
);

const origin = "https://radio.example.test";

const environment = ConfigProvider.fromUnknown({
  RATCAST_URL: origin,
  RATCAST_OPERATOR_TOKEN: "unused",
});

const invoke = (args: readonly string[], request: typeof fetch) =>
  runRatcast(["wiki", ...args]).pipe(
    Effect.provideService(ConfigProvider.ConfigProvider, environment),
    Effect.provideService(FetchHttpClient.Fetch, request)
  );

it.effect(
  "projects every public command to an anonymous JSON request using the capability input schema",
  () =>
    Effect.gen(function* publicReader() {
      const seen: string[] = [];

      const fetchResult: typeof fetch = (input, init) => {
        const headers = new Headers(init?.headers);
        expect(headers.has("authorization")).toBe(false);
        expect(headers.get("content-type")).toBe("application/json");
        expect(init?.method).toBe("POST");
        expect(init?.redirect).toBe("manual");

        const body =
          init?.body instanceof Uint8Array
            ? new TextDecoder().decode(init.body)
            : "";

        const url = input instanceof Request ? input.url : String(input);
        seen.push(`${url} ${body}`);

        return Promise.resolve(
          Response.json({
            generation: 1,
            total: 0,
            offset: 0,
            next: null,
            hits: [],
          })
        );
      };

      for (const args of [
        ["listPages", "--kind", "guest"],
        ["read", "--path", "/guests"],
        ["search", "--query", "pens", "--limit", "3"],
        ["transcript", "--episodeId", "one", "--start", "11.5"],
        ["backlinks", "--path", "/episodes/one"],
      ]) {
        yield* invoke(args, fetchResult);
      }

      expect(seen).toEqual([
        `${origin}/api/listPages {"kind":"guest"}`,
        `${origin}/api/read {"path":"/guests"}`,
        `${origin}/api/search {"limit":3,"query":"pens"}`,
        `${origin}/api/transcript {"episodeId":"one","start":11.5}`,
        `${origin}/api/backlinks {"path":"/episodes/one"}`,
      ]);
    }).pipe(Effect.provide(runtime))
);

it.effect(
  "fails with ReadFailure for missing content and malformed responses",
  () =>
    Effect.gen(function* rejectBadResponse() {
      for (const response of [
        Response.json({ error: "Not published" }, { status: 400 }),
        Response.json({}),
      ]) {
        const result = yield* invoke(["read", "--path", "/"], () =>
          Promise.resolve(response)
        ).pipe(Effect.result);

        expect(
          Result.isFailure(result) &&
            Schema.is(ReadFailure)(result.failure) &&
            result.failure.message
        ).toBe(
          response.status === 400
            ? "Not published"
            : "Invalid results for read."
        );
      }
    }).pipe(Effect.provide(runtime))
);
