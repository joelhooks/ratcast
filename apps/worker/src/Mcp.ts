import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type {
  CallToolRequest,
  CallToolResult,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker";
import type { GrantAction } from "@ratcast/domain/Grant/Grant.values";
import {
  AgentCancel,
  AgentEdit,
  AgentPrepare,
  AgentPut,
} from "@ratcast/domain/Podcast/Editorial.commands";
import type { AgentAction } from "@ratcast/domain/Podcast/Editorial.commands";
import { Podcast } from "@ratcast/domain/Podcast/Podcast.aggregate";
import { ShowSlug } from "@ratcast/domain/Podcast/Podcast.id";
import { currentShowStatus } from "@ratcast/domain/Podcast/ShowStatus.view";
import { Episode, ReleaseId } from "@ratcast/domain/Podcast/Values";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { Grants, sha256 } from "./Grants.ts";

const target = { show: ShowSlug };

const writeTarget = {
  ...target,
  commandId: Schema.String.check(
    Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,79}$/iu)
  ),
};

const ReadShow = Schema.Struct(target);

const WriteTarget = Schema.Struct(writeTarget);

const PutDraft = Schema.Struct({ ...writeTarget, episode: Episode });

const ReleaseCommand = Schema.Struct({ ...writeTarget, releaseId: ReleaseId });

interface Access {
  readonly id: string;
  readonly shows: readonly string[];
  readonly actions: readonly (typeof GrantAction.Type)[];
}

interface ToolInput {
  readonly show: typeof ShowSlug.Type;
}

const failure = (text: string): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text }],
});

const success = (text: string): CallToolResult => ({
  content: [{ type: "text", text }],
});

const validator = new CfWorkerJsonSchemaValidator();

const defineTool = <A extends ToolInput>(
  name: string,
  description: string,
  schema: Schema.Decoder<A>,
  action: typeof GrantAction.Type,
  handler: (input: A, access: Access) => Effect.Effect<CallToolResult>
) => {
  const { schema: jsonSchema, definitions } =
    Schema.toJsonSchemaDocument(schema);

  const inputSchema = {
    ...jsonSchema,
    type: "object" as const,
    $defs: definitions,
  };

  const tool: Tool = { name, description, inputSchema };
  const validate = validator.getValidator(inputSchema);
  const parse = Schema.decodeUnknownOption(schema);

  return {
    tool,
    run: (args: CallToolRequest["params"]["arguments"], access: Access) => {
      const input = validate(args).valid ? parse(args) : Option.none<A>();

      if (Option.isNone(input)) {
        return Effect.succeed(failure("Invalid tool arguments."));
      }

      if (
        !access.shows.includes(input.value.show) ||
        !access.actions.includes(action)
      ) {
        return Effect.succeed(
          failure("Grant does not allow this action on this show.")
        );
      }

      return handler(input.value, access);
    },
  };
};

const unauthorized = HttpServerResponse.empty({
  status: 401,
  headers: {
    "www-authenticate": 'Bearer realm="ratcast-mcp"',
    "cache-control": "no-store",
  },
});

export const McpRoute = Effect.gen(function* makeMcpRoute() {
  const grants = yield* Grants;
  const podcasts = yield* Podcast;

  const origins = yield* Config.String("RATCAST_MCP_ALLOWED_ORIGINS").pipe(
    Config.withDefault(""),
    Effect.orElseSucceed(() => "")
  );

  const allowedOrigins = new Set(
    origins
      .split(",")
      .map((origin) => origin.trim())
      .filter((origin) => {
        const url = URL.parse(origin);

        return (
          url !== null &&
          (url.protocol === "http:" || url.protocol === "https:") &&
          url.origin === origin
        );
      })
  );

  const edit = Effect.fn("Ratcast.mcpCommand")(function* edit(
    input: typeof WriteTarget.Type,
    access: Access,
    action: typeof AgentAction.Type
  ) {
    const key = `grant:${access.id}:${action._tag}:${input.show}:${input.commandId}`;
    const fingerprint = yield* sha256(JSON.stringify(action));

    const result = yield* podcasts
      .send(
        input.show,
        new AgentEdit({
          action,
          receipt: { grantId: access.id, key, fingerprint },
        }),
        {
          commandId: `mcp:${yield* sha256(key)}:${fingerprint}`,
        }
      )
      .pipe(Effect.result);

    return Result.isSuccess(result)
      ? success(
          JSON.stringify({
            version: result.success.version,
            events: result.success.events.map((event) => event._tag),
          })
        )
      : failure(result.failure._tag);
  });

  const tools = [
    defineTool(
      "show_status",
      "Read a show's current feed generation and release statuses.",
      ReadShow,
      "read",
      ({ show }) =>
        podcasts.get(show).pipe(
          Effect.map((state) =>
            state.settings === null
              ? failure("Unknown show.")
              : success(
                  JSON.stringify({
                    title: state.settings.title,
                    ...currentShowStatus(state),
                  })
                )
          )
        )
    ),
    defineTool(
      "list_episodes",
      "List working episodes on a show.",
      ReadShow,
      "read",
      ({ show }) =>
        podcasts.get(show).pipe(
          Effect.map((state) =>
            state.settings === null
              ? failure("Unknown show.")
              : success(
                  JSON.stringify({
                    episodes: state.episodes.filter(
                      (episode) => !(state.withdrawn ?? []).includes(episode.id)
                    ),
                  })
                )
          )
        )
    ),
    defineTool(
      "put_episode_draft",
      "Save an episode draft using already uploaded media. Nothing goes live.",
      PutDraft,
      "prepare",
      (input, access) =>
        edit(input, access, AgentPut.make({ episode: input.episode }))
    ),
    defineTool(
      "prepare_release",
      "Freeze a draft release for operator review. Nothing goes live.",
      ReleaseCommand,
      "prepare",
      (input, access) =>
        edit(input, access, AgentPrepare.make({ releaseId: input.releaseId }))
    ),
    defineTool(
      "cancel_schedule",
      "Cancel a waiting schedule before activation.",
      ReleaseCommand,
      "schedule-cancel",
      (input, access) =>
        edit(input, access, AgentCancel.make({ releaseId: input.releaseId }))
    ),
  ];

  return Effect.fn("Ratcast.mcp")(function* mcp(
    request: HttpServerRequest.HttpServerRequest
  ) {
    const access = yield* grants.authenticate(request.headers.authorization);

    if (access === null) {
      return unauthorized;
    }

    const { origin } = request.headers;

    if (origin !== undefined && !allowedOrigins.has(origin)) {
      return HttpServerResponse.empty({
        status: 403,
        headers: { "cache-control": "no-store" },
      });
    }

    const web = yield* HttpServerRequest.toWeb(request);
    const headers = new Headers(web.headers);
    headers.delete("authorization");

    const context = yield* Effect.context();
    const run = Effect.runPromiseWith(context);

    // oxlint-disable-next-line typescript/no-deprecated -- The SDK low-level server takes Effect-derived JSON Schema without adding Zod contracts.
    const server = new Server(
      { name: "Ratcast", version: "0.2.0" },
      { capabilities: { tools: {} }, jsonSchemaValidator: validator }
    );

    const transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
      maxRequestBodySize: 32_768,
    });

    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: tools.map(({ tool }) => tool),
    }));
    server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
      const found = tools.find(({ tool }) => tool.name === params.name);

      return found === undefined
        ? failure("Unknown tool.")
        : run(found.run(params.arguments, access));
    });

    yield* Effect.promise(() => server.connect(transport));

    const response = yield* Effect.promise(() =>
      transport.handleRequest(new Request(web, { headers }))
    ).pipe(Effect.ensuring(Effect.promise(() => server.close())));

    response.headers.set("cache-control", "no-store");

    return HttpServerResponse.fromWeb(response);
  });
});
