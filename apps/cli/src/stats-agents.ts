import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schema from "effect/Schema";

const Entry = Schema.Struct({
  name: Schema.NonEmptyString,
  pattern: Schema.NonEmptyString,
  category: Schema.optional(Schema.String),
});

const Document = Schema.Struct({
  entries: Schema.Array(Entry).check(Schema.isMinLength(1)),
});

const decodeDocument = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Document)
);

export class InvalidAgentSnapshot extends Schema.TaggedError<
  InvalidAgentSnapshot,
  { readonly brand: unique symbol }
>()("InvalidAgentSnapshot", {
  reason: Schema.Literals(["revision", "download", "invalid-pattern"]),
  message: Schema.String,
}) {}

const names = ["bots", "apps", "devices", "libraries"] as const;

export const refreshAgentSnapshot = Effect.fn("Ratcast.refreshAgentSnapshot")(
  function* refreshAgentSnapshot(commit: string) {
    if (!/^[0-9a-f]{40}$/u.test(commit)) {
      return yield* new InvalidAgentSnapshot({
        reason: "revision",
        message: "Pass a full lowercase OPAWG/user-agents-v2 commit SHA.",
      });
    }

    const client = yield* HttpClient.HttpClient;

    const { forEach: traverse } = Effect;

    const files = yield* traverse(
      names,
      (name) =>
        Effect.gen(function* downloadList() {
          const response = yield* client.get(
            `https://raw.githubusercontent.com/opawg/user-agents-v2/${commit}/src/${name}.json`
          );

          if (response.status !== 200) {
            return yield* new InvalidAgentSnapshot({
              reason: "download",
              message: `OPAWG ${name}.json answered HTTP ${response.status}; snapshot not emitted.`,
            });
          }

          const { entries } = yield* decodeDocument(yield* response.text);

          for (const { pattern } of entries) {
            yield* Effect.try({
              try: () => new RegExp(pattern, "u"),
              catch: () =>
                new InvalidAgentSnapshot({
                  reason: "invalid-pattern",
                  message: `Invalid expression in OPAWG ${name}.json; snapshot not emitted.`,
                }),
            });
          }

          return [name, entries] as const;
        }),
      { concurrency: 4 }
    );

    return { commit, ...Object.fromEntries(files) };
  }
);
