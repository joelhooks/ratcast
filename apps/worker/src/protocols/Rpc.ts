import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schema from "effect/Schema";

const Id = Schema.Union([Schema.String, Schema.Finite]);

export const Params = Schema.Record(Schema.String, Schema.Unknown);

export const Envelope = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  method: Schema.String,
  id: Schema.optional(Id),
  params: Schema.optional(Params),
});

export interface Request {
  readonly id: typeof Id.Type;
  readonly method: string;
  readonly params: typeof Params.Type;
}

const headers = { "cache-control": "no-store" };

export const failure = (
  id: typeof Id.Type | null,
  code: number,
  message: string,
  status = 400
) =>
  HttpServerResponse.jsonUnsafe(
    { jsonrpc: "2.0", id, error: { code, message } },
    { headers, status }
  );

export const reply = (
  id: typeof Id.Type,
  result: typeof Schema.Unknown.Type,
  contentType = "application/json"
) =>
  HttpServerResponse.jsonUnsafe(
    { jsonrpc: "2.0", id, result },
    { headers, contentType }
  );
