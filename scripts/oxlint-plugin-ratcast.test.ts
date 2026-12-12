import { RuleTester } from "oxlint/plugins-dev";
import { describe, expect, it, test } from "vitest";

import { taggedErrorNoMessageOnly } from "./oxlint-plugin-patterns.ts";
import { domainImportAllowed, domainImports } from "./oxlint-plugin-ratcast.ts";

const domainFile = "/repo/packages/domain/src/Podcast/Podcast.aggregate.ts";

const workerFile = "/repo/apps/worker/src/App.ts";

RuleTester.describe = (text, method) => {
  describe(text, method);
};

RuleTester.it = (text, method) => {
  it(text, method);
};

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

test("domainImportAllowed keeps the model to effect, Domain and its own files", () => {
  expect(domainImportAllowed(domainFile, "effect/Schema")).toBe(true);
  expect(domainImportAllowed(domainFile, "@alchemy.run/domain/Story")).toBe(
    true
  );
  expect(domainImportAllowed(domainFile, "../Publishing/PublishRetry.ts")).toBe(
    true
  );
  expect(domainImportAllowed(domainFile, "@ratcast/feed/rss")).toBe(false);
  expect(domainImportAllowed(domainFile, "@alchemy.run/cloudflare")).toBe(
    false
  );
  expect(domainImportAllowed(domainFile, "node:crypto")).toBe(false);
  expect(domainImportAllowed(domainFile, "effectful")).toBe(false);
  expect(domainImportAllowed(domainFile, "../../../feed/src/rss.ts")).toBe(
    false
  );
});

tester.run("ratcast/domain-imports", domainImports, {
  valid: [
    { code: 'import * as Schema from "effect/Schema";', filename: domainFile },
    {
      code: 'import * as Domain from "@alchemy.run/domain";',
      filename: domainFile,
    },
    {
      code: 'export { Podcast } from "./Podcast.aggregate.ts";',
      filename: domainFile,
    },
    {
      code: 'import { renderFeed } from "@ratcast/feed/rss";',
      filename: workerFile,
    },
  ],
  invalid: [
    {
      code: 'import { renderFeed } from "@ratcast/feed/rss";',
      filename: domainFile,
      errors: [{ messageId: "outsideDomain" }],
    },
    {
      code: 'export * from "../../../../apps/worker/src/Keys.ts";',
      filename: domainFile,
      errors: [{ messageId: "outsideDomain" }],
    },
    {
      code: 'const mod = await import("effect/Schema");',
      filename: domainFile,
      errors: [{ messageId: "dynamicImport" }],
    },
  ],
});

tester.run(
  "rat-stack-patterns/tagged-error-no-message-only",
  taggedErrorNoMessageOnly,
  {
    valid: [
      {
        filename: workerFile,
        code: 'import * as S from "effect/Schema"; class Missing extends S.TaggedError()("Missing", { episode: S.String }) {}',
      },
      {
        filename: domainFile,
        code: 'import { Schema as S } from "effect"; class Refused extends S.TaggedError()("Refused", { message: S.Literal("Refused") }) {}',
      },
    ],
    invalid: [
      {
        filename: workerFile,
        code: 'import * as S from "effect/Schema"; class Missing extends S.TaggedError()("Missing", { message: S.String }) {}',
        errors: [{ messageId: "messageOnly" }],
      },
      {
        filename: domainFile,
        code: 'import { TaggedError as Failure, Struct, String } from "effect/Schema"; class Refused extends Failure()("Refused", Struct({ message: String })) {}',
        errors: [{ messageId: "messageOnly" }],
      },
    ],
  }
);
