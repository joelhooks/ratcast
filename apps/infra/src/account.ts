import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { sameAccount } from "./account-id.ts";

export class AccountMismatch extends Schema.TaggedError<
  AccountMismatch,
  { readonly brand: unique symbol }
>()("AccountMismatch", { message: Schema.String }) {}

export const accountMismatch = (found: string, pinned: string) =>
  new AccountMismatch({
    message: `Ratcast is pinned to Cloudflare account ${pinned}, but these credentials belong to ${found}. Fix: use credentials for the account selected in the deploy config.`,
  });

export const accountPin = (pinned: string) =>
  Layer.effectDiscard(
    Effect.gen(function* pinAccount() {
      const resolve = yield* CloudflareEnvironment;
      const resolved = yield* Effect.exit(resolve);

      const foreign = Exit.isSuccess(resolved)
        ? Option.some(resolved.value.accountId)
        : Option.none<string>();

      yield* foreign.pipe(
        Option.filter((found) => !sameAccount(found, pinned)),
        Option.match({
          onNone: () => Effect.void,
          onSome: (found) => Effect.die(accountMismatch(found, pinned)),
        })
      );
    })
  );
