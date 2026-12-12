import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schema from "effect/Schema";

import { answer } from "./protocols/A2a.ts";
import { mcp } from "./protocols/Mcp.ts";
import { Envelope, failure } from "./protocols/Rpc.ts";

export { agentCard } from "./protocols/A2a.ts";

export { mcpProtocolVersions, capabilities } from "./protocols/Mcp.ts";

export interface Surface {
  readonly title: string;
  readonly origin: string;
  readonly resources: readonly {
    readonly uri: string;
    readonly name: string;
    readonly read: () => string;
  }[];
  readonly tools: readonly {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: unknown;
  }[];
  readonly call: (
    name: string,
    input: typeof Schema.Unknown.Type
  ) => Effect.Effect<unknown, string>;
}

export const protocol = Effect.fn("Ratcast.publicProtocol")(function* protocol(
  surface: Surface,
  path: "/mcp/public" | "/a2a",
  body: typeof Schema.Unknown.Type,
  headers: Readonly<Record<string, string>>
) {
  if (!Schema.is(Envelope)(body)) {
    return failure(null, -32_600, "Invalid JSON-RPC request.");
  }

  if (body.id === undefined) {
    if (path === "/mcp/public" && body.method.startsWith("notifications/")) {
      return HttpServerResponse.empty({ status: 202 });
    }

    return failure(null, -32_600, "A request ID is required.");
  }

  const request = {
    id: body.id,
    method: body.method,
    params: body.params ?? {},
  };

  return yield* path === "/a2a"
    ? answer(surface, request)
    : mcp(surface, request, headers);
});
