import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type { Surface } from "../PublicProtocols.ts";
import { failure, reply } from "./Rpc.ts";
import type { Request } from "./Rpc.ts";

export const agentCard = (origin: string, title: string) => ({
  name: title,
  description: `Search the public ${title} archive for passages and their sources.`,
  capabilities: {
    extendedAgentCard: false,
    streaming: false,
    pushNotifications: false,
  },
  defaultInputModes: ["text/plain"],
  defaultOutputModes: ["text/plain"],
  supportedInterfaces: [
    {
      protocolBinding: "JSONRPC",
      protocolVersion: "1.0",
      url: `${origin}/a2a`,
    },
  ],
  skills: [
    {
      id: "search",
      name: "Search the archive",
      description:
        "Find published conversations by topic or guest, with excerpts and links to the original sources.",
      tags: ["podcast", "search", "transcripts"],
    },
  ],
  version: "0.1.0",
});

const Message = Schema.Struct({
  messageId: Schema.NonEmptyString,
  contextId: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.Literal("message")),
  role: Schema.Literals(["user", "ROLE_USER"]),
  parts: Schema.Array(
    Schema.Struct({
      kind: Schema.optional(Schema.Literal("text")),
      text: Schema.String,
    })
  ),
});

const Search = Schema.Struct({
  generation: Schema.Finite,
  hits: Schema.Array(
    Schema.Struct({
      title: Schema.String,
      text: Schema.String,
      url: Schema.String,
    })
  ),
});

const cite = (search: typeof Search.Type) =>
  search.hits.length === 0
    ? "No published passages matched your question."
    : search.hits
        .slice(0, 5)
        .map((hit) => `${hit.title}\n${hit.text}\nSource: ${hit.url}`)
        .join("\n\n");

export const answer = Effect.fn("Ratcast.a2aAnswer")(function* answer(
  surface: Surface,
  request: Request
) {
  const { id, method, params } = request;

  if (method !== "message/send" && method !== "SendMessage") {
    return failure(id, -32_601, "Unknown A2A method.", 404);
  }

  const { message } = params;

  if (!Schema.is(Message)(message)) {
    return failure(id, -32_602, "A user message with text parts is required.");
  }

  const query = message.parts
    .map((part) => part.text)
    .join("\n")
    .trim();

  if (!query) {
    return failure(id, -32_602, "Empty search question.");
  }

  const results = yield* surface
    .call("search", { query, limit: 5 })
    .pipe(Effect.result);

  if (Result.isFailure(results)) {
    return failure(id, -32_602, results.failure);
  }

  if (!Schema.is(Search)(results.success)) {
    return failure(id, -32_603, "Invalid archive response.", 500);
  }

  const text = cite(results.success);

  const ids = {
    contextId: message.contextId ?? `context-${message.messageId}`,
    messageId: `reply-${message.messageId}`,
  };

  const result =
    method === "SendMessage"
      ? { message: { ...ids, role: "ROLE_AGENT", parts: [{ text }] } }
      : {
          ...ids,
          kind: "message",
          role: "agent",
          parts: [{ kind: "text", text }],
        };

  return reply(id, result, "application/a2a+json");
});
