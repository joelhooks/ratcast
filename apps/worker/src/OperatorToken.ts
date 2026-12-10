import { grantBearerPrefix } from "@ratcast/domain/Grant/Grant.values";
import { Operator } from "@ratcast/domain/Operator.context";
import {
  OperatorToken,
  Unauthorized,
} from "@ratcast/domain/Operator.middleware";
import * as Config from "effect/Config";
import * as Mac from "effect/crypto/Mac";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

export const operatorTokenName = "RATCAST_OPERATOR_TOKEN";

export const operatorTokenConfig = Config.option(
  Config.Redacted(operatorTokenName)
);

const encoder = new TextEncoder();

export const bearerMatches = (
  token: Option.Option<Redacted.Redacted>,
  authorization?: string
) => {
  if (Option.isNone(token) || authorization === undefined) {
    return false;
  }

  const expected = Redacted.value(token.value);

  return (
    expected.length > 0 &&
    !expected.toLowerCase().startsWith(grantBearerPrefix) &&
    Mac.timingSafeEqual(
      encoder.encode(authorization),
      encoder.encode(`Bearer ${expected}`)
    )
  );
};

export const bearerAuthorized = (authorization?: string) =>
  operatorTokenConfig.pipe(
    Effect.orElseSucceed(() => Option.none<Redacted.Redacted>()),
    Effect.map((token) => bearerMatches(token, authorization))
  );

export const OperatorTokenLive = Layer.succeed(
  OperatorToken,
  (effect, { headers }) =>
    bearerAuthorized(headers.authorization).pipe(
      Effect.flatMap((authorized) =>
        authorized
          ? Effect.provideService(effect, Operator, { authenticated: true })
          : Effect.fail(new Unauthorized())
      )
    )
);
