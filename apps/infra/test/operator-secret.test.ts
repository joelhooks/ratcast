import { expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import example from "../../../deploy/example.config.ts";
import { operatorTokenEnv } from "../src/alchemy-guard.ts";
import {
  operatorSecret,
  putTimeout,
  secretUrl,
} from "../src/operator-secret.ts";
import { statsKey } from "../src/stats-key.ts";

const sentinel = "sentinel-secret-operator-token-31a7";

const apiToken = "not-a-real-cloudflare-token";

const SentBody = Schema.Struct({ body: Schema.Uint8Array });

const decodeSent = Schema.decodeUnknownSync(SentBody);

const sentText = (request: HttpClientRequest.HttpClientRequest) =>
  request.method === "PUT"
    ? new TextDecoder().decode(decodeSent(request.body).body)
    : "";

type PutReply = (
  request: HttpClientRequest.HttpClientRequest
) => Effect.Effect<Response, HttpClientError.HttpClientError>;

interface Replies {
  readonly list: () => Response;
  readonly put: PutReply;
}

const jsonAnswer = (status: number, body: string) => () =>
  new Response(body, {
    status,
    headers: { "content-type": "application/json" },
  });

const secretList =
  (...names: readonly string[]) =>
  () =>
    Response.json({
      success: true,
      errors: [],
      result: names.map((name) => ({ name, type: "secret_text" })),
    });

const putAnswers =
  (status: number, body: string): PutReply =>
  () =>
    Effect.succeed(jsonAnswer(status, body)());

const putConfirmed = putAnswers(
  200,
  JSON.stringify({ success: true, errors: [] })
);

const offlineCloudflare = (replies: Replies) => {
  const sent: HttpClientRequest.HttpClientRequest[] = [];

  const layer = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      sent.push(request);

      const answer =
        request.method === "GET"
          ? Effect.succeed(replies.list())
          : replies.put(request);

      return answer.pipe(
        Effect.map((response) => HttpClientResponse.fromWeb(request, response))
      );
    })
  );

  return { layer, sent };
};

const recordingConsole = () => {
  const lines: string[] = [];

  const record = (...args: readonly unknown[]) => {
    lines.push(args.map(String).join(" "));
  };

  return {
    lines,
    console: { ...globalThis.console, error: record, log: record },
  };
};

const runSecret = (
  args: readonly string[],
  environment: Record<string, string>,
  replies: Replies,
  command: typeof operatorSecret | typeof statsKey = operatorSecret
) =>
  Effect.gen(function* run() {
    const cloudflare = offlineCloudflare(replies);
    const output = recordingConsole();

    const exit = yield* command(args, example).pipe(
      Effect.tapError((refused) => Console.error(refused.message)),
      Effect.provide(cloudflare.layer),
      Effect.provideService(Console.Console, output.console),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown(environment)
      ),
      Effect.exit
    );

    const { sent } = cloudflare;

    return {
      exit,
      printed: output.lines.join("\n"),
      sent,
      methods: sent.map(({ method }) => method),
      wire: sent
        .map((request) => `${request.url} ${sentText(request)}`)
        .join("\n"),
    };
  });

const cleared = {
  CLOUDFLARE_ACCOUNT_ID: example.accountId,
  CLOUDFLARE_API_TOKEN: apiToken,
  [operatorTokenEnv]: sentinel,
};

const absent = { list: secretList("SOME_OTHER_SECRET"), put: putConfirmed };

const present = {
  list: secretList("SOME_OTHER_SECRET", operatorTokenEnv),
  put: putConfirmed,
};

it.effect(
  "the stats key writes once only under its own name and never prints its value",
  () =>
    Effect.gen(function* checkStatsKey() {
      const key = "x".repeat(43);
      const environment = { ...cleared, RATCAST_STATS_KEY: key };
      const created = yield* runSecret([], environment, absent, statsKey);

      expect(Exit.isSuccess(created.exit)).toBe(true);
      expect(created.methods).toEqual(["GET", "PUT"]);
      expect(created.wire).toContain('"name":"RATCAST_STATS_KEY"');
      expect(created.printed).not.toContain(key);

      const existing = yield* runSecret(
        [],
        environment,
        { list: secretList("RATCAST_STATS_KEY"), put: putConfirmed },
        statsKey
      );

      expect(Exit.isFailure(existing.exit)).toBe(true);
      expect(existing.methods).toEqual(["GET"]);
      expect(existing.printed).not.toContain(key);

      const malformed = yield* runSecret(
        [],
        { ...environment, RATCAST_STATS_KEY: "too-short" },
        absent,
        statsKey
      );

      expect(Exit.isFailure(malformed.exit)).toBe(true);
      expect(malformed.methods).toEqual([]);
    })
);

it.effect(
  "when the Worker has no operator secret yet, lists names then creates it with one PUT, from the environment only",
  () =>
    Effect.gen(function* createsSecret() {
      const { exit, printed, sent, methods } = yield* runSecret(
        [],
        cleared,
        absent
      );

      const url = secretUrl(example.accountId, "ratcast");
      const [list, put] = sent;

      expect(Exit.isSuccess(exit), printed).toBe(true);
      expect(methods).toEqual(["GET", "PUT"]);
      expect(list?.url).toBe(url);
      expect(list?.headers.authorization).toBe(`Bearer ${apiToken}`);
      expect(put?.url).toBe(url);
      expect(put?.headers.authorization).toBe(`Bearer ${apiToken}`);
      expect(put && JSON.parse(sentText(put))).toEqual({
        name: operatorTokenEnv,
        text: sentinel,
        type: "secret_text",
      });
      expect(printed).toContain("Set RATCAST_OPERATOR_TOKEN as a secret");
      expect(printed).not.toContain(sentinel);
    })
);

it.effect(
  "when the operator secret is already set, refuses without writing: rotation is a separate, later operation",
  () =>
    Effect.gen(function* alreadySet() {
      const { exit, printed, methods, wire } = yield* runSecret(
        [],
        cleared,
        present
      );

      expect(Exit.isFailure(exit)).toBe(true);
      expect(methods).toEqual(["GET"]);
      expect(printed).toContain("already set");
      expect(printed).toContain("rotating it is a separate, later operation");
      expect(printed).not.toContain("--rotate");
      expect(printed).not.toContain(sentinel);
      expect(wire).not.toContain(sentinel);
    })
);

it.effect(
  "a list call that fails or can't be read refuses and never PUTs: 404, 403, 500, and malformed bodies",
  () =>
    Effect.gen(function* ambiguousList() {
      const listed = JSON.stringify({
        success: true,
        result: [{ name: operatorTokenEnv, type: "secret_text" }],
      });

      const cases: readonly [string, () => Response, string][] = [
        [
          "404",
          jsonAnswer(
            404,
            JSON.stringify({
              success: false,
              errors: [{ code: 10_007, message: "script_not_found" }],
            })
          ),
          "deploy the Worker first",
        ],
        ["403", jsonAnswer(403, "{}"), "HTTP 403"],
        ["500", jsonAnswer(500, "upstream error"), "HTTP 500"],
        ["500 with a list", jsonAnswer(500, listed), "HTTP 500"],
        ["not JSON", jsonAnswer(200, "<html>oops</html>"), "not a successful"],
        ["no result", jsonAnswer(200, '{"success":true}'), "not a successful"],
        [
          "success false",
          jsonAnswer(200, '{"success":false,"result":[]}'),
          "not a successful",
        ],
        [
          "result not a list",
          jsonAnswer(
            200,
            JSON.stringify({ success: true, result: operatorTokenEnv })
          ),
          "not a successful",
        ],
        [
          "an entry without a name",
          jsonAnswer(
            200,
            JSON.stringify({ success: true, result: [{ type: "secret_text" }] })
          ),
          "not a successful",
        ],
      ];

      for (const [label, list, reason] of cases) {
        const { exit, printed, methods, wire } = yield* runSecret([], cleared, {
          list,
          put: putConfirmed,
        });

        expect(Exit.isFailure(exit), label).toBe(true);
        expect(methods, label).toEqual(["GET"]);
        expect(printed, label).toContain(reason);
        expect(printed, label).toContain("no secret was written");
        expect(printed, label).not.toContain(sentinel);
        expect(wire, label).not.toContain(sentinel);
      }
    })
);

const transportFailure: PutReply = (request) =>
  Effect.fail(
    new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({
        request,
        description: "connection reset",
      }),
    })
  );

const expectReconcile = (
  label: string,
  result: {
    readonly exit: Exit.Exit<void, unknown>;
    readonly printed: string;
    readonly methods: readonly string[];
    readonly wire: string;
  }
) => {
  expect(Exit.isFailure(result.exit), label).toBe(true);
  expect(result.methods, label).toEqual(["GET", "PUT"]);
  expect(result.printed, label).toContain("ambiguous");
  expect(result.printed, label).toContain("may or may not be set");
  expect(result.printed, label).toContain("Not retrying");
  expect(result.printed, label).toContain("Re-list the binding metadata");
  expect(result.printed, label).toContain(
    secretUrl(example.accountId, "ratcast")
  );
  expect(result.printed, label).toContain("/api/ShowStatus/");
  expect(result.printed, label).toContain("should answer 200");
  expect(result.printed, label).toContain("should answer 401");
  expect(result.printed, label).not.toContain(sentinel);
  expect(result.wire.split(sentinel), label).toHaveLength(2);
};

it.effect(
  "an ambiguous PUT is never retried and asks for a reconcile: network error, timeout, non-2xx without a clear refusal, unreadable 2xx",
  () =>
    Effect.gen(function* ambiguousPut() {
      const cases: readonly [string, PutReply][] = [
        ["network error", transportFailure],
        ["500 with HTML", putAnswers(500, "<html>bad gateway</html>")],
        ["502 with {}", putAnswers(502, "{}")],
        [
          "500 success false without codes",
          putAnswers(500, '{"success":false,"errors":[]}'),
        ],
        ["503 claiming success", putAnswers(503, '{"success":true}')],
        ["200 unreadable", putAnswers(200, "not json")],
        [
          "200 success false without codes",
          putAnswers(200, '{"success":false}'),
        ],
      ];

      for (const [label, put] of cases) {
        expectReconcile(
          label,
          yield* runSecret([], cleared, { list: absent.list, put })
        );
      }

      const hanging = yield* Effect.forkChild(
        runSecret([], cleared, { list: absent.list, put: () => Effect.never })
      );

      yield* TestClock.adjust(Duration.sum(putTimeout, Duration.seconds(1)));

      const timedOut = yield* Fiber.join(hanging);

      expectReconcile("timeout", timedOut);
      expect(timedOut.printed).toContain("no answer within");
    })
);

it.effect(
  "a clear Cloudflare refusal of the PUT says nothing was written, without echoing the token",
  () =>
    Effect.gen(function* cloudflareRefuses() {
      const { exit, printed, methods } = yield* runSecret([], cleared, {
        list: absent.list,
        put: putAnswers(
          400,
          JSON.stringify({
            success: false,
            errors: [{ code: 10_007, message: "script_not_found" }],
          })
        ),
      });

      expect(Exit.isFailure(exit)).toBe(true);
      expect(methods).toEqual(["GET", "PUT"]);
      expect(printed).toContain("10007");
      expect(printed).toContain("nothing was written");
      expect(printed).not.toContain("ambiguous");
      expect(printed).not.toContain(sentinel);
    })
);

it.effect(
  "refuses before any request: any argument (including --rotate), the token in argv, a missing or foreign account, a missing API token, a missing operator token",
  () =>
    Effect.gen(function* refusals() {
      const cases: readonly [readonly string[], Record<string, string>][] = [
        [["--rotate"], cleared],
        [["--profile", "ratcast"], cleared],
        [[sentinel], cleared],
        [[], { ...cleared, CLOUDFLARE_ACCOUNT_ID: "1".repeat(32) }],
        [[], { CLOUDFLARE_API_TOKEN: apiToken, [operatorTokenEnv]: sentinel }],
        [
          [],
          {
            CLOUDFLARE_ACCOUNT_ID: example.accountId,
            [operatorTokenEnv]: sentinel,
          },
        ],
        [
          [],
          {
            CLOUDFLARE_ACCOUNT_ID: example.accountId,
            CLOUDFLARE_API_TOKEN: apiToken,
          },
        ],
      ];

      for (const [args, environment] of cases) {
        const { exit, printed, sent } = yield* runSecret(
          args,
          environment,
          absent
        );

        expect(Exit.isFailure(exit), printed).toBe(true);
        expect(sent, printed).toEqual([]);
        expect(printed).not.toContain(sentinel);
      }
    })
);
