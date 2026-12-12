import { implement } from "@rat-stack/capability/define";
import { toCommand } from "@rat-stack/capability/to-command";
import { ReadFailure, readers, Results } from "@ratcast/reader/Capabilities";
import { Command } from "effect/cli";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { trimBase } from "./guid.ts";

type Reader = (typeof readers)[number]["contract"];

const decode = Schema.decodeOption(Schema.fromJsonString(Results));

const failure = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ error: Schema.NonEmptyString }),
      Schema.Struct({
        _tag: Schema.Literal("ReadFailure"),
        message: Schema.NonEmptyString,
      }),
    ])
  )
);

const call = Effect.fn("Ratcast.wiki")(
  function* call(name: Reader["name"], input: Reader["input"]["Type"]) {
    const origin = yield* Config.String("RATCAST_URL");
    const client = yield* HttpClient.HttpClient;

    const request = HttpClientRequest.post(
      `${trimBase(origin)}/api/${name}`
    ).pipe(HttpClientRequest.bodyJsonUnsafe(input));

    const response = yield* client.execute(request);
    const body = yield* response.text;

    if (response.status !== 200) {
      const detail = failure(body);

      return yield* new ReadFailure({
        tool: name,
        message: Option.match(detail, {
          onSome: (value) => ("error" in value ? value.error : value.message),
          onNone: () => `Reader ${name} returned HTTP ${response.status}.`,
        }),
      });
    }

    const result = decode(body);

    if (Option.isNone(result)) {
      return yield* new ReadFailure({
        tool: name,
        message: `Invalid results for ${name}.`,
      });
    }

    return result.value;
  },
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
  Effect.mapError((cause) =>
    Schema.is(ReadFailure)(cause)
      ? cause
      : ReadFailure.make({ message: cause.message })
  )
);

const commands = readers.map(({ contract }) =>
  toCommand(implement(contract, (input) => call(contract.name, input)))
);

export const wiki = Command.make("wiki").pipe(
  Command.withDescription(
    "Explore published episodes, guests, and transcripts at RATCAST_URL without signing in"
  ),
  Command.withSubcommands(commands)
);
