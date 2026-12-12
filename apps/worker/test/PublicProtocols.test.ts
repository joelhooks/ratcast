import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { expect } from "vitest";

import { agentCard, protocol } from "../src/PublicProtocols.ts";
import type { Surface } from "../src/PublicProtocols.ts";

const path = "/mcp/public";

const origin = "https://pod.example.test";

const tool = {
  name: "search",
  description: "Search public episodes",
  inputSchema: { type: "object", properties: { query: { type: "string" } } },
};

const link = `${origin}/episodes/example?t=30`;

const matches = {
  generation: 3,
  hits: [{ title: "Example", text: "Working with effects", url: link }],
};

const surface: Surface = {
  title: "Example show",
  origin,
  tools: [tool],
  resources: [
    { name: "Example", uri: `${origin}/index.md`, read: () => "# Example" },
  ],
  call: (name, input) => {
    expect(name).toBe("search");
    expect(input).toEqual({ query: "effects", limit: 5 });

    return Effect.succeed(matches);
  },
};

const version = "2026-07-28";

const meta = {
  "io.modelcontextprotocol/protocolVersion": version,
  "io.modelcontextprotocol/clientCapabilities": {},
};

const routing = (method: string) => ({
  "mcp-method": method,
  "mcp-protocol-version": version,
});

const json = (response: HttpServerResponse.HttpServerResponse) =>
  Effect.promise(() => HttpServerResponse.toWeb(response).json());

it.effect(
  "legacy MCP negotiation and public tools need no server session",
  () =>
    Effect.gen(function* legacy() {
      for (const protocolVersion of [
        "2024-11-05",
        "2025-03-26",
        "2025-06-18",
        "2025-11-25",
      ]) {
        const init = yield* protocol(
          surface,
          path,
          {
            jsonrpc: "2.0",
            id: 0,
            method: "initialize",
            params: {
              protocolVersion,
              capabilities: {},
              clientInfo: { name: "reader", version: "1.0" },
            },
          },
          {}
        );

        expect(init.headers["mcp-session-id"]).toBeUndefined();
        expect(yield* json(init)).toMatchObject({
          id: 0,
          result: { protocolVersion, capabilities: { tools: {} } },
        });
      }

      const ready = yield* protocol(
        surface,
        path,
        { jsonrpc: "2.0", method: "notifications/initialized" },
        {}
      );

      expect(ready.status).toBe(202);

      const list = yield* protocol(
        surface,
        path,
        { jsonrpc: "2.0", method: "tools/list", id: "a" },
        {}
      );

      expect(yield* json(list)).toMatchObject({
        id: "a",
        result: {
          tools: [
            {
              ...tool,
              annotations: { readOnlyHint: true, destructiveHint: false },
            },
          ],
        },
      });
    })
);

it.effect(
  "modern MCP discovers and invokes the same search with matching routing headers",
  () =>
    Effect.gen(function* modern() {
      const discovery = yield* protocol(
        surface,
        path,
        {
          jsonrpc: "2.0",
          method: "server/discover",
          id: 2,
          params: { _meta: meta },
        },
        routing("server/discover")
      );

      expect(yield* json(discovery)).toMatchObject({
        result: {
          resultType: "complete",
          supportedVersions: [version],
          cacheScope: "public",
        },
      });
      const method = "tools/call";

      const body = {
        jsonrpc: "2.0",
        id: 3,
        method,
        params: {
          name: "search",
          arguments: { query: "effects", limit: 5 },
          _meta: meta,
        },
      };

      const call = yield* protocol(surface, path, body, {
        ...routing(method),
        "mcp-name": "search",
      });

      expect(yield* json(call)).toMatchObject({
        result: {
          resultType: "complete",
          structuredContent: matches,
          content: [{ type: "text", text: JSON.stringify(matches) }],
        },
      });

      for (const headers of [
        {},
        routing(method),
        { ...routing(method), "mcp-name": "edit" },
        routing("tools/list"),
      ]) {
        const rejected = yield* protocol(surface, path, body, headers);
        expect(rejected.status).toBe(400);
      }
    })
);

it.effect(
  "invalid requests cannot access editorial commands or unlisted tools",
  () =>
    Effect.gen(function* invalid() {
      for (const params of [
        { name: "publish" },
        { name: "episode_put" },
        { name: "search", arguments: [] },
      ]) {
        const bad = yield* protocol(
          surface,
          path,
          { jsonrpc: "2.0", id: 4, method: "tools/call", params },
          {}
        );

        expect(yield* json(bad)).toMatchObject({
          id: 4,
          error: { code: -32_602 },
        });
      }

      const bad = yield* protocol(
        surface,
        path,
        [{ jsonrpc: "2.0", id: 3, method: "ping" }],
        {}
      );

      expect(yield* json(bad)).toMatchObject({
        id: null,
        error: { code: -32_600 },
      });
    })
);

it.effect(
  "A2A returns only matching published excerpts with citations and context",
  () =>
    Effect.gen(function* a2a() {
      expect(agentCard(origin, surface.title).supportedInterfaces).toEqual([
        {
          protocolBinding: "JSONRPC",
          protocolVersion: "1.0",
          url: `${origin}/a2a`,
        },
      ]);

      const message = {
        role: "user",
        messageId: "q",
        contextId: "ctx",
        parts: [{ kind: "text", text: " effects " }],
      };

      const request = {
        id: "turn",
        method: "message/send",
        jsonrpc: "2.0",
        params: { message },
      };

      const answer = yield* protocol(surface, "/a2a", request, {});
      expect(answer.headers["content-type"]).toContain("application/a2a+json");
      const text = `Example\nWorking with effects\nSource: ${link}`;
      expect(yield* json(answer)).toMatchObject({
        id: "turn",
        result: {
          role: "agent",
          contextId: "ctx",
          parts: [{ kind: "text", text }],
        },
      });

      const current = yield* protocol(
        surface,
        "/a2a",
        {
          ...request,
          method: "SendMessage",
          params: {
            message: {
              ...message,
              role: "ROLE_USER",
              parts: [{ text: "effects" }],
            },
          },
        },
        {}
      );

      expect(yield* json(current)).toMatchObject({
        result: {
          message: { role: "ROLE_AGENT", contextId: "ctx", parts: [{ text }] },
        },
      });

      const empty = yield* protocol(
        surface,
        "/a2a",
        { ...request, params: { message: { ...message, parts: [] } } },
        {}
      );

      expect(yield* json(empty)).toMatchObject({
        id: "turn",
        error: { code: -32_602 },
      });
    })
);

const send = (
  method: string,
  params: Record<string, string | Record<string, string>> = {}
) =>
  protocol(surface, path, { id: 1, jsonrpc: "2.0", method, params }, {}).pipe(
    Effect.flatMap(json)
  );

it.effect(
  "only published Markdown resources and the citation prompt can be read",
  () =>
    Effect.gen(function* resources() {
      const uri = `${origin}/index.md`;
      expect(yield* send("resources/list")).toMatchObject({
        result: { resources: [{ uri, mimeType: "text/markdown" }] },
      });
      expect(yield* send("resources/read", { uri })).toMatchObject({
        result: { contents: [{ uri, text: "# Example" }] },
      });
      expect(
        yield* send("resources/read", { uri: `${origin}/admin/reader` })
      ).toMatchObject({ error: { code: -32_002 } });
      expect(yield* send("prompts/list")).toMatchObject({
        result: { prompts: [{ name: "cite-moment" }] },
      });

      const prompt: unknown = yield* send("prompts/get", {
        name: "cite-moment",
        arguments: { question: "testing" },
      });

      expect(prompt).toMatchObject({
        result: { messages: [{ role: "user", content: { type: "text" } }] },
      });
      expect(JSON.stringify(prompt)).toContain("testing");
    })
);
