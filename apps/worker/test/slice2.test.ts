// @effect-diagnostics-next-line nodeBuiltinImport:off -- Capture CLI stdout through an isolated console; the CLI itself uses Effect Console.
import { Console as NodeConsole } from "node:console";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Node Console's output requires a native Writable.
import { PassThrough } from "node:stream";

import { NodeServices } from "@effect/platform-node";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Json } from "@ratcast/cli/client";
import { runRatcast } from "@ratcast/cli/command";
import { renderFeed } from "@ratcast/feed/rss";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Console from "effect/Console";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { expect } from "vitest";

import RatcastTestWorker from "./fixtures/RatcastTestWorker.ts";
import {
  auth,
  episodeFor,
  harness,
  jsonBody,
  ratcast,
  token,
  tokenConfig,
  waitFor,
} from "./support.ts";

const { test } = harness("slice2");

const hasAudit = process.env.RATCAST_FAULTS === "1";

type Api = ReturnType<typeof ratcast>;

const testcase = (
  name: string,
  run: (api: Api) => Effect.Effect<void>,
  needsAudit = false
) => {
  test.provider.skipIf(needsAudit && !hasAudit)(
    name,
    (stack) =>
      Effect.gen(function* runtimeCase() {
        // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors; this local test closes them with orDie.
        const worker = yield* stack
          .deploy(RatcastTestWorker)
          .pipe(Effect.orDie);

        const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);

        expect(["localhost", "127.0.0.1", "[::1]"]).toContain(
          new URL(url).hostname
        );
        yield* run(ratcast(url));
      }).pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, tokenConfig)
      ),
    150_000
  );
};

const grantAuth = (secret: string) => ({ authorization: `Bearer ${secret}` });

const parseGrant = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({ id: Schema.String, secret: Schema.String })
  )
);

const issue = Effect.fn("Test.issueGrant")(function* issue(
  api: Api,
  show: string,
  actions: readonly string[],
  expiresAt?: number
) {
  const response = yield* api.call("/admin/grants", {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: jsonBody({
      label: "Test agent",
      shows: [show],
      actions,
      expiresAt: expiresAt ?? (yield* Clock.currentTimeMillis) + 120_000,
    }),
  });

  expect(response.status).toBe(201);
  expect(response.headers["cache-control"]).toBe("no-store");

  return yield* parseGrant(response.text).pipe(
    Effect.catch(() =>
      Effect.die(new Error("Issue response has no grant credential."))
    )
  );
});

const sdk = (api: Api, secret: string) =>
  Effect.acquireRelease(
    Effect.gen(function* connect() {
      const client = new Client({ name: "ratcast-test", version: "1" });

      const transport = new StreamableHTTPClientTransport(
        new URL("/mcp", api.url),
        { requestInit: { headers: grantAuth(secret) } }
      );

      yield* Effect.promise(() => client.connect(transport));

      return client;
    }),
    (client) => Effect.promise(() => client.close())
  );

const rpc = (
  api: Api,
  secret: string,
  method: string,
  params: Json,
  extra: Readonly<Record<string, string>> = {}
) =>
  api.call("/mcp", {
    method: "POST",
    headers: {
      ...grantAuth(secret),
      ...extra,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: jsonBody({ jsonrpc: "2.0", id: 1, method, params }),
  });

const initialize = (api: Api, secret: string) =>
  rpc(api, secret, "initialize", {
    protocolVersion: "2025-11-25",
    clientInfo: { name: "ratcast-test", version: "1" },
    capabilities: {},
  });

const cli = (api: Api, credential: string, ...args: readonly string[]) =>
  cliWithOutput(api, credential, [], ...args);

const cliWithOutput = (
  api: Api,
  credential: string,
  output: string[],
  ...args: readonly string[]
) => {
  const stdout = new PassThrough().setEncoding("utf-8");
  stdout.on("data", (chunk: string) => {
    output.push(chunk);
  });

  return runRatcast([...args, "--url", api.url, "--token", credential]).pipe(
    Effect.provideService(Console.Console, new NodeConsole({ stdout })),
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        FetchHttpClient.layer,
        Digest.layerWebCrypto
      )
    ),
    Effect.exit
  );
};

const feed = (api: Api, show: string) => api.call(`/shows/${show}/feed.xml`);

const live = (api: Api, show: string, generation: number) =>
  waitFor(
    `${show} reached generation ${generation}`,
    api.reconcile().pipe(Effect.andThen(api.state(show))),
    (state) => state.live === generation,
    15_000
  );

testcase(
  "A1/A2/A3/A4/A6: SDK grant prepares, cannot publish or cross shows; operator promotes exact bytes",
  (api) =>
    Effect.gen(function* agentPublish() {
      expect(yield* api.seed("a", ["one"])).toEqual([200, 201, 201, 200]);
      expect(yield* api.seed("b", ["other"])).toEqual([200, 201, 201, 200]);
      const grant = yield* issue(api, "a", ["read", "prepare"]);
      const client = yield* sdk(api, grant.secret);
      const result = yield* Effect.promise(() => client.listTools());
      expect(result.tools.map(({ name }) => name).toSorted()).toEqual([
        "cancel_schedule",
        "list_episodes",
        "prepare_release",
        "put_episode_draft",
        "show_status",
      ]);

      const callTool = (name: string, args: Record<string, Json>) =>
        Effect.promise(() => client.callTool({ name, arguments: args }));

      expect((yield* callTool("list_episodes", { show: "b" })).isError).toBe(
        true
      );
      expect(
        (yield* callTool("cancel_schedule", {
          show: "a",
          releaseId: "r1",
          commandId: "no-scope",
        })).isError
      ).toBe(true);
      expect((yield* callTool("show_status", { show: "a" })).isError).not.toBe(
        true
      );
      const draft = { ...episodeFor("one", 4096), title: "Frozen title" };
      expect(
        (yield* callTool("put_episode_draft", {
          show: "a",
          commandId: "write",
          episode: draft,
        })).isError
      ).not.toBe(true);
      expect(
        (yield* callTool("prepare_release", {
          show: "a",
          commandId: "prepare",
          releaseId: "r1",
        })).isError
      ).not.toBe(true);
      expect(
        (yield* callTool("prepare_release", {
          show: "a",
          commandId: "prepare",
          releaseId: "r1",
        })).isError
      ).not.toBe(true);
      expect(
        (yield* callTool("prepare_release", {
          show: "a",
          commandId: "prepare",
          releaseId: "other",
        })).isError
      ).toBe(true);

      const state = yield* api.state("a");

      const snapshot = yield* Effect.fromNullishOr(
        state.preparations?.[0]?.snapshot
      ).pipe(Effect.orDie);

      expect(state.agentReceipts?.map(({ grantId }) => grantId)).toEqual([
        grant.id,
        grant.id,
      ]);
      expect(state.releases).toEqual([]);
      expect(state.schedules).toEqual([]);
      yield* api.reconcile();
      expect((yield* api.calls("a"))["put-1"]).toBeUndefined();
      expect((yield* api.call("/__test/saga/a/r1")).text).toBe(
        '{"status":"NotStarted"}'
      );
      expect((yield* feed(api, "a")).status).toBe(404);

      expect(
        (yield* callTool("publish", { show: "a", releaseId: "r1" })).isError
      ).toBe(true);

      for (const command of ["Publish", "SchedulePublish", "Redrive"]) {
        const response = yield* api.call(`/api/${command}`, {
          method: "POST",
          headers: {
            ...grantAuth(grant.secret),
            "content-type": "application/json",
          },
          body: jsonBody({
            target: "a",
            input:
              command === "SchedulePublish"
                ? { releaseId: "r1", dueAt: snapshot.dueAt }
                : { releaseId: "r1" },
          }),
        });

        expect(response.status, `A2 grant at operator ${command}`).toBe(401);
      }

      expect(
        (yield* api.call("/admin/reconcile", {
          method: "POST",
          headers: grantAuth(grant.secret),
        })).status
      ).toBe(401);
      expect(
        (yield* api.call("/admin/grants", { headers: grantAuth(grant.secret) }))
          .status
      ).toBe(401);
      expect(
        Exit.isFailure(yield* cli(api, grant.secret, "publish", "a", "r1"))
      ).toBe(true);
      expect(yield* api.state("a")).toEqual(state);

      expect(
        (yield* callTool("put_episode_draft", {
          show: "a",
          commandId: "later",
          episode: { ...draft, title: "Not in the prepared release" },
        })).isError
      ).not.toBe(true);
      expect(
        (yield* api.call(`/admin/grants/${grant.id}`, {
          method: "DELETE",
          headers: auth,
        })).status
      ).toBe(200);
      expect((yield* rpc(api, grant.secret, "tools/list", {})).status).toBe(
        401
      );
      expect(Exit.isSuccess(yield* cli(api, token, "publish", "a", "r1"))).toBe(
        true
      );
      const committed = yield* live(api, "a", 1);
      expect(committed.manifest).toEqual(snapshot);
      expect((yield* feed(api, "a")).text).toBe(renderFeed(snapshot));

      const status = yield* waitFor(
        "A6 status retains committed release",
        api.call("/api/ShowStatus/a", { headers: auth }),
        (response) =>
          response.status === 200 &&
          response.text.includes('"status":"committed"'),
        10_000
      );

      expect(status.text).toContain('"live":1');
    }).pipe(Effect.scoped)
);

testcase("A5: ledger expiry rejects the next call", (api) =>
  Effect.gen(function* expires() {
    const expiresAt = (yield* Clock.currentTimeMillis) + 1500;
    const grant = yield* issue(api, "a", ["read"], expiresAt);
    expect((yield* initialize(api, grant.secret)).status).toBe(200);
    yield* waitFor(
      "expiry on next request",
      initialize(api, grant.secret),
      ({ status }) => status === 401,
      10_000
    );
  })
);

testcase("A7/A8: cancel wins before activation and loses afterwards", (api) =>
  Effect.gen(function* cancel() {
    const show = "schedule";
    expect(yield* api.seed(show, ["one"])).toEqual([200, 201, 201, 200]);
    const dueAt = (yield* Clock.currentTimeMillis) + 3000;
    expect(
      (yield* api.command("SchedulePublish", show, "waiting", {
        releaseId: "waiting",
        dueAt,
      })).status
    ).toBe(200);
    const grant = yield* issue(api, show, ["schedule-cancel"]);

    const cancelled = yield* rpc(api, grant.secret, "tools/call", {
      name: "cancel_schedule",
      arguments: { show, commandId: "cancel", releaseId: "waiting" },
    });

    expect(cancelled.status).toBe(200);
    expect(cancelled.text).not.toContain('"isError":true');
    yield* waitFor(
      "past due time",
      Clock.currentTimeMillis,
      (now) => now > dueAt,
      10_000
    );
    yield* api.reconcile();
    const state = yield* api.state(show);
    expect(state.schedules[0]?.outcome).toBe("cancelled");
    expect(state.releases).toEqual([]);
    expect((yield* feed(api, show)).status).toBe(404);

    expect((yield* api.fault(show, "hold", true)).status).toBe(200);
    expect(
      (yield* api.command("SchedulePublish", show, "active", {
        releaseId: "active",
        dueAt,
      })).status
    ).toBe(200);
    yield* waitFor(
      "activation",
      api.reconcile().pipe(Effect.andThen(api.state(show))),
      (current) => current.releases[0]?.status === "pending",
      10_000
    );
    expect(
      (yield* api.command("CancelSchedule", show, "late", {
        releaseId: "active",
      })).status
    ).toBe(409);
    expect(
      (yield* api.command("Abandon", show, "no-backdoor", {
        releaseId: "active",
      })).status
    ).toBe(409);
    expect((yield* api.fault(show, "hold", false)).status).toBe(200);
    expect(
      (yield* live(api, show, 1)).schedules.map(({ outcome }) => outcome)
    ).toEqual(["cancelled", "accepted"]);
  })
);

testcase(
  "A9/A10: correct title, chapters and explicit rating, then withdraw the only item",
  (api) =>
    Effect.gen(function* editorial() {
      const show = "editorial";
      const media = `/media/${show}/episodes/one.mp3`;

      const release = (id: string) =>
        api.command("Publish", show, id, { releaseId: id });

      expect(yield* api.seed(show, ["one"])).toEqual([200, 201, 201, 200]);
      expect((yield* release("original")).status).toBe(200);
      const original = yield* live(api, show, 1);
      const firstXml = (yield* feed(api, show)).text;
      const oldEpisode = original.manifest?.episodes[0];

      expect(firstXml.split("<item>")[1]).toContain(
        "<itunes:explicit>false</itunes:explicit>"
      );
      expect(
        (yield* api.call(`/admin/media/${show}/chapters/one.json`, {
          method: "PUT",
          headers: { ...auth, "content-type": "application/json+chapters" },
          body: jsonBody({
            version: "1.2.0",
            chapters: [{ startTime: 0, title: "Opening" }],
          }),
        })).status
      ).toBe(201);
      expect(
        Exit.isSuccess(
          yield* cli(
            api,
            token,
            "episode",
            "correct",
            show,
            "one",
            "--title",
            "Corrected title",
            "--notes",
            "Corrected notes",
            "--chapters",
            "chapters/one.json",
            "--explicit",
            "true"
          )
        )
      ).toBe(true);
      expect((yield* feed(api, show)).text).toBe(firstXml);
      expect((yield* release("corrected")).status).toBe(200);
      const corrected = yield* live(api, show, 2);
      const xml = (yield* feed(api, show)).text;
      expect(xml).toContain("<title>Corrected title</title>");
      expect(xml).toContain("<description>Corrected notes</description>");
      expect(xml.split("<item>")[1]).toContain(
        "<itunes:explicit>true</itunes:explicit>"
      );
      expect(corrected.manifest?.episodes[0]?.explicit).toBe(true);
      expect(xml).toContain(
        `<podcast:chapters url="${api.url}/media/${show}/chapters/one.json"`
      );
      expect(xml).toContain(`<enclosure url="${api.url}${media}"`);
      expect(xml).toContain(
        `<guid isPermaLink="false">${oldEpisode?.guid}</guid>`
      );
      expect(corrected.manifest?.episodes[0]?.publishedAt).toBe(
        oldEpisode?.publishedAt
      );
      expect((yield* api.call(`/media/${show}/chapters/one.json`)).status).toBe(
        200
      );

      expect(
        Exit.isSuccess(
          yield* cli(
            api,
            token,
            "episode",
            "correct",
            show,
            "one",
            "--explicit",
            "false"
          )
        )
      ).toBe(true);
      expect((yield* api.state(show)).episodes[0]?.explicit).toBe(false);
      expect((yield* feed(api, show)).text).toBe(xml);

      expect(
        Exit.isSuccess(
          yield* cli(api, token, "episode", "withdraw", show, "one")
        )
      ).toBe(true);
      expect((yield* feed(api, show)).text).toBe(xml);
      expect((yield* api.call(media)).status).toBe(200);
      expect((yield* release("withdrawn")).status).toBe(200);
      expect((yield* live(api, show, 3)).manifest?.episodes).toEqual([]);
      expect((yield* feed(api, show)).text).not.toContain("<item>");
      expect((yield* api.call(media)).status).toBe(404);
      expect((yield* api.call(media, { method: "HEAD" })).status).toBe(404);
      expect((yield* api.call(`/media/${show}/chapters/one.json`)).status).toBe(
        404
      );
    })
);

testcase(
  "A11: only the grant hash persists in Durable Object state and events",
  (api) =>
    Effect.gen(function* custody() {
      const grant = yield* issue(api, "audit", ["prepare"]);
      expect(yield* api.seed("audit", ["one"])).toEqual([200, 201, 201, 200]);

      const prepared = yield* rpc(api, grant.secret, "tools/call", {
        name: "prepare_release",
        arguments: {
          show: "audit",
          releaseId: "candidate",
          commandId: "candidate",
        },
      });

      expect(prepared.status).toBe(200);
      expect(prepared.text).not.toContain('"isError":true');
      const listed = yield* api.call("/admin/grants", { headers: auth });
      const grants = yield* api.call("/__test/audit/grants", { headers: auth });

      const podcasts = yield* api.call("/__test/audit/audit", {
        headers: auth,
      });

      const hash = Buffer.from(
        yield* Effect.promise(() =>
          crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(grant.secret)
          )
        )
      ).toString("hex");

      for (const response of [prepared, listed, grants, podcasts]) {
        expect(response.status).toBe(200);
        expect(
          response.text.includes(grant.secret),
          "grant bearer leaked"
        ).toBe(false);
      }

      expect(grants.text.includes(hash)).toBe(true);
      expect(grants.text.includes("GrantIssued")).toBe(true);
      expect(podcasts.text.includes("AgentCommandRecorded")).toBe(true);
      expect(podcasts.text.includes(grant.id)).toBe(true);
      expect(listed.text.includes(hash)).toBe(false);
    }),
  true
);

testcase(
  "operator CLI issues, lists and revokes grants and cancels a waiting schedule",
  (api) =>
    Effect.gen(function* operatorCli() {
      const show = "cli-review";
      yield* api.seed(show, ["one"]);
      const expires = String((yield* Clock.currentTimeMillis) + 60_000);
      const output: string[] = [];
      expect(
        Exit.isSuccess(
          yield* cliWithOutput(
            api,
            token,
            output,
            "grant",
            "issue",
            "--label",
            "CLI agent",
            "--show",
            show,
            "--action",
            "read",
            "--expires",
            expires
          )
        )
      ).toBe(true);
      const grant = yield* parseGrant(output.join("\n")).pipe(Effect.orDie);
      const listed: string[] = [];
      expect(
        Exit.isSuccess(
          yield* cliWithOutput(api, token, listed, "grant", "list")
        )
      ).toBe(true);
      expect(listed.join("\n")).toContain(grant.id);
      expect(listed.join("\n").includes(grant.secret)).toBe(false);
      expect(
        Exit.isSuccess(yield* cli(api, token, "grant", "revoke", grant.id))
      ).toBe(true);
      expect((yield* initialize(api, grant.secret)).status).toBe(401);
      expect(
        Exit.isSuccess(
          yield* cli(api, token, "publish", show, "waiting", "--at", expires)
        )
      ).toBe(true);
      expect(
        Exit.isSuccess(
          yield* cli(api, token, "schedule", "cancel", show, "waiting")
        )
      ).toBe(true);
      expect((yield* api.state(show)).schedules[0]?.outcome).toBe("cancelled");
    })
);

testcase("A12: the operator token is not an MCP credential", (api) =>
  Effect.gen(function* operatorRefused() {
    const response = yield* initialize(api, token);
    expect(response.status, "A12 operator bearer at MCP initialization").toBe(
      401
    );
    expect(response.headers["www-authenticate"]).toContain("Bearer");

    const hostile = yield* api.call("/mcp", {
      headers: { ...auth, origin: "https://example.org" },
    });

    expect(hostile.status).toBe(401);
  })
);

const editDraft = (
  api: Api,
  secret: string,
  show: string,
  commandId: string,
  title: string
) =>
  rpc(api, secret, "tools/call", {
    name: "put_episode_draft",
    arguments: {
      show,
      commandId,
      episode: { ...episodeFor("one", 4096), title },
    },
  });

testcase(
  "working releases refuse unreviewed edits; prepared promotion does not approve a newer edit",
  (api) =>
    Effect.gen(function* reviews() {
      const show = "review";
      expect(yield* api.seed(show, ["one"])).toEqual([200, 201, 201, 200]);
      const grant = yield* issue(api, show, ["prepare"]);

      const edited = yield* editDraft(
        api,
        grant.secret,
        show,
        "first-edit",
        "Agent A"
      );

      expect(edited.text).toContain("AgentCommandRecorded");
      expect(
        (yield* editDraft(api, grant.secret, "outside", "outside", "Denied"))
          .text
      ).toContain("Grant does not allow");

      const refused = yield* api.command("Publish", show, "refused", {
        releaseId: "refused",
      });

      expect(refused.status).toBe(409);
      expect(refused.text).toContain('"episodeIds":["one"]');

      const schedule = yield* api.command(
        "SchedulePublish",
        show,
        "unreviewed-schedule",
        {
          releaseId: "unreviewed",
          dueAt: (yield* Clock.currentTimeMillis) + 60_000,
        }
      );

      expect(schedule.status).toBe(409);
      expect(
        (yield* rpc(api, grant.secret, "tools/call", {
          name: "prepare_release",
          arguments: { show, commandId: "prep", releaseId: "frozen" },
        })).text
      ).toContain("ReleasePrepared");
      expect(
        (yield* editDraft(api, grant.secret, show, "second-edit", "Agent B"))
          .text
      ).toContain("AgentCommandRecorded");
      expect(
        Exit.isSuccess(
          yield* cli(api, token, "publish", show, "frozen", "--prepared")
        )
      ).toBe(true);
      const first = yield* live(api, show, 1);
      expect(first.manifest?.episodes[0]?.title).toBe("Agent A");
      expect(first.unreviewed).toHaveLength(1);
      expect(
        Exit.isSuccess(
          yield* cli(
            api,
            token,
            "publish",
            show,
            "accepted",
            "--accept-agent-edits"
          )
        )
      ).toBe(true);
      const second = yield* live(api, show, 2);
      expect(second.manifest?.episodes[0]?.title).toBe("Agent B");
      expect(second.unreviewed).toEqual([]);
      expect(
        (yield* editDraft(api, grant.secret, show, "third-edit", "Agent C"))
          .text
      ).toContain("AgentCommandRecorded");
      expect(
        Exit.isSuccess(
          yield* cli(api, token, "episode", "discard-agent-edit", show, "one")
        )
      ).toBe(true);
      expect((yield* api.state(show)).episodes[0]?.title).toBe("Agent B");
      expect(
        Exit.isSuccess(yield* cli(api, token, "publish", show, "after-discard"))
      ).toBe(true);
      const third = yield* live(api, show, 3);
      expect(third.manifest?.episodes[0]?.title).toBe("Agent B");
      expect(Exit.isSuccess(yield* cli(api, token, "status", show))).toBe(true);
    })
);

testcase(
  "late agent edits block activation even after the operator accepts earlier edits",
  (api) =>
    Effect.gen(function* lateEdit() {
      const show = "late-edit";
      yield* api.seed(show, ["one"]);
      const grant = yield* issue(api, show, ["prepare"]);
      yield* editDraft(api, grant.secret, show, "first", "First");
      const at = (yield* Clock.currentTimeMillis) + 4000;
      expect(
        Exit.isSuccess(
          yield* cli(
            api,
            token,
            "publish",
            show,
            "waiting",
            "--at",
            String(at),
            "--accept-agent-edits"
          )
        )
      ).toBe(true);
      expect((yield* api.state(show)).unreviewed).toEqual([]);
      yield* editDraft(api, grant.secret, show, "later", "Later");

      const blocked = yield* waitFor(
        "schedule blocked",
        api.reconcile().pipe(Effect.andThen(api.state(show))),
        (state) => state.schedules.some(({ outcome }) => outcome === "blocked"),
        15_000
      );

      expect(blocked.live).toBe(0);
      expect(blocked.schedules[0]?.reason).toContain("one");
      expect(blocked.releases).toHaveLength(0);
    })
);

testcase(
  "grant Origins are allowlisted after auth; validator accepts good input and rejects malformed input",
  (api) =>
    Effect.gen(function* validation() {
      const grant = yield* issue(api, "valid", ["prepare"]);
      yield* api.seed("valid", ["one"]);
      const origin = { origin: "https://mcp.example.test" };

      const call = (args: Json, headers: Readonly<Record<string, string>>) =>
        rpc(
          api,
          grant.secret,
          "tools/call",
          { name: "put_episode_draft", arguments: args },
          headers
        );

      const args = {
        show: "valid",
        commandId: "schema",
        episode: episodeFor("one", 4096),
      };

      expect(
        (yield* call(args, { origin: "https://not-allowed.example.test" }))
          .status
      ).toBe(403);
      expect(
        (yield* call(
          { ...args, episode: { ...args.episode, length: "not a number" } },
          origin
        )).text
      ).toContain("Invalid tool arguments");
      expect((yield* call(args, origin)).text).toContain(
        "AgentCommandRecorded"
      );
    })
);

testcase(
  "open preparation cap refuses the sixth and a discard frees room",
  (api) =>
    Effect.gen(function* cap() {
      const show = "cap";
      yield* api.seed(show, ["one"]);
      const grant = yield* issue(api, show, ["prepare"]);

      const prepareOne = (id: string) =>
        rpc(api, grant.secret, "tools/call", {
          name: "prepare_release",
          arguments: { show, commandId: id, releaseId: id },
        });

      for (const id of ["one", "two", "three", "four", "five"]) {
        expect((yield* prepareOne(id)).text).toContain("ReleasePrepared");
      }

      expect((yield* prepareOne("six")).text).toContain("PreparationLimit");
      expect(
        (yield* api.command("Discard", show, "discard-one", {
          releaseId: "one",
        })).status
      ).toBe(200);
      expect((yield* api.state(show)).preparations).toHaveLength(4);
      expect((yield* prepareOne("seven")).text).toContain("ReleasePrepared");
    })
);

testcase(
  "operator can discard; a moved base cannot promote a stale prepared snapshot",
  (api) =>
    Effect.gen(function* stale() {
      const show = "stale";
      expect(yield* api.seed(show, ["one"])).toEqual([200, 201, 201, 200]);
      expect(
        Exit.isSuccess(
          yield* cli(api, token, "release", "prepare", show, "discarded")
        )
      ).toBe(true);
      expect(
        Exit.isSuccess(
          yield* cli(api, token, "release", "discard", show, "discarded")
        )
      ).toBe(true);
      expect(
        (yield* api.command("Publish", show, "discarded", {
          releaseId: "discarded",
        })).status
      ).toBe(409);
      expect(
        (yield* api.command("PrepareRelease", show, "prepare-stale", {
          releaseId: "old",
        })).status
      ).toBe(200);
      expect(
        (yield* api.command("Publish", show, "new", { releaseId: "new" }))
          .status
      ).toBe(200);
      yield* live(api, show, 1);
      expect(
        (yield* api.command("Publish", show, "publish-old", {
          releaseId: "old",
        })).status
      ).toBe(409);
    })
);
