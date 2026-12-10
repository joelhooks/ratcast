import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Path from "effect/Path";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { sha256Hex, trimBase } from "./guid.ts";

export type Json =
  | string
  | number
  | boolean
  | null
  | readonly Json[]
  | { readonly [key: string]: Json };

export interface Target {
  readonly url: string;
  readonly token: Redacted.Redacted;
}

export class RatcastRefused extends Schema.TaggedError<
  RatcastRefused,
  { readonly brand: unique symbol }
>()("RatcastRefused", { status: Schema.Int, message: Schema.String }) {}

const refused = (request: string, status: number, body: string) =>
  new RatcastRefused({
    status,
    message: `${request} answered ${status}: ${body}`,
  });

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Json));

const extensionTypes = new Map([
  [".json", "application/json+chapters"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".m4a", "audio/x-m4a"],
  [".mp3", "audio/mpeg"],
  [".mp4", "audio/mp4"],
  [".png", "image/png"],
  [".srt", "application/x-subrip"],
  [".vtt", "text/vtt"],
]);

export const typeFor = (file: string) =>
  extensionTypes.get(file.slice(file.lastIndexOf(".")).toLowerCase());

export const commandId = (operation: string, slug: string, input: Json) =>
  sha256Hex(JSON.stringify(input)).pipe(
    Effect.map((hash) => `cli:${operation}:${slug}:${hash.slice(0, 24)}`)
  );

const answer = Effect.fn("Ratcast.answer")(function* answer(
  label: string,
  response: HttpClientResponse.HttpClientResponse,
  accept: readonly number[]
) {
  const body = yield* response.text;

  if (!accept.includes(response.status)) {
    return yield* refused(label, response.status, body);
  }

  if (body === "") {
    return null;
  }

  return yield* decodeJson(body).pipe(
    Effect.mapError((cause) => refused(label, response.status, cause.message))
  );
});

export const sendCommand = Effect.fn("Ratcast.sendCommand")(
  function* sendCommand(
    target: Target,
    command: string,
    slug: string,
    input: Json,
    idBasis: Json = input
  ) {
    const client = yield* HttpClient.HttpClient;

    const request = HttpClientRequest.post(
      `${trimBase(target.url)}/api/${command}`
    ).pipe(
      HttpClientRequest.bearerToken(target.token),
      HttpClientRequest.bodyJsonUnsafe({
        target: slug,
        commandId: yield* commandId(command, slug, idBasis),
        input,
      })
    );

    return yield* answer(command, yield* client.execute(request), [200]);
  }
);

export const showStatus = Effect.fn("Ratcast.showStatus")(function* showStatus(
  target: Target,
  slug: string
) {
  const client = yield* HttpClient.HttpClient;

  const request = HttpClientRequest.get(
    `${trimBase(target.url)}/api/ShowStatus/${slug}`
  ).pipe(HttpClientRequest.bearerToken(target.token));

  return yield* answer("ShowStatus", yield* client.execute(request), [200]);
});

export const statsReport = Effect.fn("Ratcast.statsReport")(
  function* statsReport(target: Target, slug: string, query: URLSearchParams) {
    const client = yield* HttpClient.HttpClient;
    const url = `${trimBase(target.url)}/api/stats/${encodeURIComponent(slug)}?${query.toString()}`;

    const request = HttpClientRequest.get(url).pipe(
      HttpClientRequest.bearerToken(target.token)
    );

    return yield* answer("stats", yield* client.execute(request), [200]);
  }
);

export const reconcile = Effect.fn("Ratcast.reconcile")(function* reconcile(
  target: Target
) {
  const client = yield* HttpClient.HttpClient;

  const request = HttpClientRequest.post(
    `${trimBase(target.url)}/admin/reconcile`
  ).pipe(HttpClientRequest.bearerToken(target.token));

  return yield* answer("reconcile", yield* client.execute(request), [200]);
});

export const manageGrant = Effect.fn("Ratcast.manageGrant")(
  function* manageGrant(
    target: Target,
    operation:
      | { readonly issue: Json }
      | { readonly revoke: string }
      | { readonly list: true }
  ) {
    const client = yield* HttpClient.HttpClient;
    const endpoint = `${trimBase(target.url)}/admin/grants`;
    let request = HttpClientRequest.get(endpoint);

    if ("issue" in operation) {
      request = HttpClientRequest.post(endpoint).pipe(
        HttpClientRequest.bodyJsonUnsafe(operation.issue)
      );
    } else if ("revoke" in operation) {
      request = HttpClientRequest.delete(
        `${endpoint}/${encodeURIComponent(operation.revoke)}`
      );
    }

    return yield* answer(
      "grant",
      yield* client.execute(
        request.pipe(HttpClientRequest.bearerToken(target.token))
      ),
      [200, 201]
    );
  }
);

export const putMedia = Effect.fn("Ratcast.putMedia")(function* putMedia(
  target: Target,
  slug: string,
  file: string,
  key: string | undefined,
  contentType: string,
  duration: number | null
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  return yield* putMediaBytes(
    target,
    slug,
    key ?? path.basename(file),
    yield* fs.readFile(file),
    contentType,
    duration
  );
});

export const putMediaBytes = Effect.fn("Ratcast.putMediaBytes")(
  function* putMediaBytes(
    target: Target,
    slug: string,
    objectKey: string,
    bytes: Uint8Array,
    contentType: string,
    duration: number | null
  ) {
    const client = yield* HttpClient.HttpClient;

    const request = HttpClientRequest.put(
      `${trimBase(target.url)}/admin/media/${slug}/${objectKey}`
    ).pipe(
      HttpClientRequest.bearerToken(target.token),
      HttpClientRequest.setHeaders(
        duration === null ? {} : { "x-ratcast-duration": String(duration) }
      ),
      HttpClientRequest.bodyUint8Array(bytes, contentType)
    );

    return yield* answer("media put", yield* client.execute(request), [201]);
  }
);

export const readShow = Effect.fn("Ratcast.readShow")(function* readShow(
  target: Target,
  slug: string
) {
  const response = yield* adminRead(target, `/admin/show-state/${slug}`);

  return yield* answer("show state", response, [200]);
});

export const adminRead = Effect.fn("Ratcast.adminRead")(function* adminRead(
  target: Target,
  path: string
) {
  const client = yield* HttpClient.HttpClient;

  return yield* client.execute(
    HttpClientRequest.get(`${trimBase(target.url)}${path}`).pipe(
      HttpClientRequest.bearerToken(target.token)
    )
  );
});

export const privateMedia = Effect.fn("Ratcast.privateMedia")(
  function* privateMedia(target: Target, slug: string, key: string) {
    const client = yield* HttpClient.HttpClient;
    const url = `${trimBase(target.url)}/admin/media/${slug}/${key}`;

    const response = yield* client.execute(
      HttpClientRequest.head(url).pipe(
        HttpClientRequest.bearerToken(target.token)
      )
    );

    if (response.status !== 200) {
      return yield* refused(`HEAD ${url}`, response.status, "");
    }

    const duration = Number(
      response.headers["x-ratcast-duration"] ?? Number.NaN
    );

    return {
      length: Number(response.headers["content-length"] ?? Number.NaN),
      type: response.headers["content-type"] ?? "",
      duration: duration > 0 ? duration : null,
    };
  }
);
