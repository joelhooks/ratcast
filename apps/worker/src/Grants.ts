import { Grant } from "@ratcast/domain/Grant/Grant.aggregate";
import {
  GrantId,
  GrantSpec,
  grantBearerPrefix,
  grantLedger,
} from "@ratcast/domain/Grant/Grant.values";
import { IssueGrant } from "@ratcast/domain/Grant/IssueGrant.command";
import { RevokeGrant } from "@ratcast/domain/Grant/RevokeGrant.command";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

const bearer = /^Bearer (?<secret>rcg_[a-f0-9]{64})$/iu;

const generate = () => ({
  id: Hex.encode(crypto.getRandomValues(new Uint8Array(16))),
  secret:
    grantBearerPrefix + Hex.encode(crypto.getRandomValues(new Uint8Array(32))),
});

export const sha256 = (input: string) =>
  Effect.promise(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(input))
  ).pipe(Effect.map((bytes) => Hex.encode(new Uint8Array(bytes))));

const privateJson = (body: Schema.Json, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: { "cache-control": "no-store" },
  });

const parseIssue = Schema.decodeUnknownOption(GrantSpec);

const parseId = Schema.is(GrantId);

export const Grants = Effect.gen(function* makeGrants() {
  const ledger = yield* Grant;

  const authenticate = Effect.fn("Ratcast.authenticateGrant")(
    function* authenticate(header: string | undefined) {
      const secret = bearer.exec(header ?? "")?.groups?.secret;

      if (secret === undefined) {
        return null;
      }

      const hash = yield* sha256(secret);
      const records = yield* ledger.get(grantLedger);
      const now = yield* Clock.currentTimeMillis;

      const entry = records.find(
        (record) =>
          record.hash === hash && !record.revoked && record.expiresAt > now
      );

      return entry === undefined
        ? null
        : { id: entry.id, shows: entry.shows, actions: entry.actions };
    }
  );

  const issue = Effect.fn("Ratcast.issueGrant")(function* issue(
    request: HttpServerRequest.HttpServerRequest
  ) {
    const spec = yield* request.json.pipe(
      Effect.map(parseIssue),
      Effect.orElseSucceed(() => Option.none<typeof GrantSpec.Type>())
    );

    if (Option.isNone(spec)) {
      return privateJson(
        {
          message:
            "Supply a label, show slugs, actions and an expiry in epoch milliseconds.",
        },
        400
      );
    }

    const { id, secret } = yield* Effect.sync(generate);
    const hash = yield* sha256(secret);
    const metadata = { ...spec.value, id, revoked: false };

    const result = yield* ledger
      .send(grantLedger, new IssueGrant({ grant: { ...metadata, hash } }))
      .pipe(Effect.result);

    return Result.isSuccess(result)
      ? privateJson({ ...metadata, secret }, 201)
      : privateJson(
          {
            message:
              "Grant was not issued. Expiry must be within 30 days, and there can be at most 256 unexpired grants.",
          },
          409
        );
  });

  const list = () =>
    ledger.get(grantLedger).pipe(
      Effect.map((records) =>
        privateJson(
          records.map(({ id, label, shows, actions, expiresAt, revoked }) => ({
            id,
            label,
            shows,
            actions,
            expiresAt,
            revoked,
          }))
        )
      )
    );

  const revoke = Effect.fn("Ratcast.revokeGrant")(function* revoke(id: string) {
    if (!parseId(id)) {
      return privateJson({ message: "Supply the issued grant id." }, 400);
    }

    const result = yield* ledger
      .send(grantLedger, new RevokeGrant({ id }))
      .pipe(Effect.result);

    return Result.isSuccess(result)
      ? privateJson({ id, revoked: true })
      : privateJson({ message: "Unknown grant." }, 404);
  });

  return { authenticate, issue, list, revoke };
});
