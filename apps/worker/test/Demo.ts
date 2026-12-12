import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Core from "@alchemy.run/test/Core";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { manageGrant, reconcile, showStatus } from "@ratcast/cli/client";
import type { Json, Target } from "@ratcast/cli/client";
import { runRatcast } from "@ratcast/cli/command";
import { toneSeconds, writeFixtures } from "@ratcast/cli/fixtures";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Console from "effect/Console";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as References from "effect/References";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { ProdNames } from "../src/ProdNames.ts";
import RatcastWorker from "../src/RatcastWorker.ts";

class DemoFailed extends Schema.TaggedError<
  DemoFailed,
  { readonly brand: unique symbol }
>()("DemoFailed", {
  reason: Schema.Literals([
    "agent-tool",
    "missing-home",
    "missing-hls",
    "non-local",
    "dev-disabled",
  ]),
  message: Schema.String,
}) {}

const show = "demo";

const releaseId = "first-release";

const options = {
  dev: true,
  sidecar: false,
  stage: `demo_${process.pid}`,
  providers: Layer.mergeAll(
    Cloudflare.providers(),
    DomainCloudflare.providers()
  ),
};

const stack = Core.scratchStack(options, "demo");

const createShow = Effect.fn("Demo.createShow")(function* createShow() {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped();
  const { audio, cover } = yield* writeFixtures(dir);
  yield* runRatcast(["media", "put", show, cover.file]);
  yield* runRatcast(["media", "put", show, audio.file]);
  yield* runRatcast([
    "show",
    "create",
    show,
    "--title",
    "Sound Check",
    "--description",
    "A podcast hosted on your own machine.",
    "--author",
    "Sound Check",
    "--owner-name",
    "Sound Check",
    "--owner-email",
    ["demo", "example.test"].join(String.fromCodePoint(64)),
    "--cover",
    "cover.png",
  ]);

  return audio.size;
});

const decodeGrant = Schema.decodeUnknownEffect(
  Schema.Struct({ id: Schema.String, secret: Schema.String })
);

const prepareAsAgent = Effect.fn("Demo.prepareAsAgent")(
  function* prepareAsAgent(url: string, secret: string, length: number) {
    const client = yield* Effect.acquireRelease(
      Effect.sync(() => new Client({ name: "ratcast-demo", version: "1" })),
      (sdk) => Effect.promise(() => sdk.close())
    );

    const transport = new StreamableHTTPClientTransport(new URL("/mcp", url), {
      requestInit: { headers: { authorization: `Bearer ${secret}` } },
    });

    yield* Effect.promise(() => client.connect(transport));

    const call = Effect.fn("Demo.callTool")(function* call(
      name: string,
      args: Record<string, Json>
    ) {
      const result = yield* Effect.promise(() =>
        client.callTool({ name, arguments: args })
      );

      if (result.isError === true) {
        return yield* new DemoFailed({
          reason: "agent-tool",
          message: `The agent could not run ${name}.`,
        });
      }

      return yield* Effect.void;
    });

    yield* call("put_episode_draft", {
      show,
      commandId: "draft",
      episode: {
        id: "first",
        guid: "ratcast:demo:first",
        title: "The 440 Hz tone",
        notes: "Thirty seconds of concert A.",
        audioKey: "tone.mp3",
        audioType: "audio/mpeg",
        length,
        duration: toneSeconds,
        explicit: false,
        type: "full",
      },
    });
    yield* call("prepare_release", { show, commandId: "prepare", releaseId });
  }
);

const publish = Effect.fn("Demo.publish")(function* publish(target: Target) {
  const length = yield* createShow().pipe(Effect.scoped);

  const grant = yield* manageGrant(target, {
    issue: {
      label: "Demo agent",
      shows: [show],
      actions: ["read", "prepare"],
      expiresAt: (yield* Clock.currentTimeMillis) + 120_000,
    },
  }).pipe(Effect.flatMap(decodeGrant));

  yield* Console.log(
    "Agent drafting the episode and preparing the release over MCP…"
  );
  yield* prepareAsAgent(target.url, grant.secret, length).pipe(
    Effect.scoped,
    Effect.ensuring(
      manageGrant(target, { revoke: grant.id }).pipe(Effect.orDie)
    )
  );
  yield* Console.log("Operator publishing the prepared release…");
  yield* runRatcast(["publish", show, releaseId, "--prepared"]);

  const status = Schema.decodeUnknownEffect(
    Schema.Struct({ live: Schema.Finite })
  );

  yield* reconcile(target).pipe(
    Effect.andThen(showStatus(target, show)),
    Effect.flatMap(status),
    Effect.repeat({
      schedule: Schedule.spaced("500 millis"),
      until: ({ live }) => live === 1,
    }),
    Effect.timeout("20 seconds")
  );
  yield* runRatcast(["verify", target.url, show]);
  const home = yield* HttpClient.get(target.url);

  if (home.status !== 200 || !(yield* home.text).includes("Sound Check")) {
    return yield* new DemoFailed({
      reason: "missing-home",
      message: "The demo show is missing from the home page.",
    });
  }

  const wiki = yield* HttpClient.get(`${target.url}/wiki.js`);

  if (wiki.status !== 200 || !(yield* wiki.text).includes("RatcastReader")) {
    return yield* new DemoFailed({
      reason: "missing-home",
      message: "The Effect UI reader bundle is unavailable.",
    });
  }

  const hls = yield* HttpClient.get(`${target.url}/hls.js`);

  if (hls.status !== 200 || !(yield* hls.text).includes("as default")) {
    return yield* new DemoFailed({
      reason: "missing-hls",
      message: "The video player module is unavailable.",
    });
  }

  return yield* Effect.void;
});

const demo = Effect.gen(function* demo() {
  yield* Console.log("Starting the local Cloudflare Worker…");
  // @effect-diagnostics-next-line unstableApiUsage:off -- The pinned Effect version supplies the demo-only operator token.
  const random = yield* SecureRandom.SecureRandom;
  const token = yield* random.uuidV4();

  const config = (url?: string) =>
    ConfigProvider.fromUnknown({
      RATCAST_OPERATOR_TOKEN: token,
      RATCAST_URL: url,
    });

  // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors; this example closes them with orDie.
  const worker = yield* stack
    .deploy(
      RatcastWorker.pipe(
        Effect.provideService(ProdNames, {
          workerName: show,
          bucketName: show,
          showPage: { homeShow: show },
        })
      )
    )
    .pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, config()),
      Effect.orDie
    );

  const local = new URL(yield* Effect.fromNullishOr(worker.url));

  if (!["localhost", "127.0.0.1", "[::1]"].includes(local.hostname)) {
    return yield* new DemoFailed({
      reason: "non-local",
      message: "Demo requires a local Worker.",
    });
  }

  const url = local.origin;
  yield* publish({ url, token: Redacted.make(token) }).pipe(
    Effect.provideService(ConfigProvider.ConfigProvider, config(url)),
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        FetchHttpClient.layer,
        Digest.layerWebCrypto
      )
    )
  );
  yield* Console.log(`
Show     ${url}/
RSS      ${url}/shows/${show}/feed.xml
Agents   ${url}/llms.txt
MCP      ${url}/mcp/public
Search   RATCAST_URL=${url} pnpm ratcast wiki search --query tone
`);

  if (!process.argv.includes("--check")) {
    yield* Console.log("Press Ctrl-C to stop the demo.");

    return yield* Effect.never;
  }

  return yield* Effect.void;
});

const run = Core.withProviders(demo, options, stack.name).pipe(
  // @effect-diagnostics-next-line unstableApiUsage:off -- Web Crypto backs the same pinned SecureRandom service.
  Effect.provide(SecureRandom.layerWebCrypto),
  // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors at teardown.
  Effect.ensuring(stack.destroy().pipe(Effect.orDie))
);

const main = Effect.gen(function* main() {
  if (!Core.resolveDev(options)) {
    return yield* new DemoFailed({
      reason: "dev-disabled",
      message: "The demo requires Alchemy dev mode. Unset ALCHEMY_TEST_DEV.",
    });
  }

  const fs = yield* FileSystem.FileSystem;

  const dotAlchemy = yield* fs.makeTempDirectoryScoped({
    prefix: "ratcast-demo-",
  });

  // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- Core returns untyped provider errors at the runtime boundary.
  return yield* Core.toEffect(run, {
    ...options,
    dotAlchemy,
    state: stack.state,
  }).pipe(Effect.orDie);
});

NodeRuntime.runMain(
  main.pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    Effect.provideService(References.MinimumLogLevel, "Warn")
  )
);
