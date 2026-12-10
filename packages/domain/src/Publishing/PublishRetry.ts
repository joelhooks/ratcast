import * as Context from "effect/Context";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { ObjectStoreUnavailable } from "./PublishFailure.ts";

export interface PublishRetryPolicy {
  readonly times: number;
  readonly base: `${number} millis`;
  readonly cap: `${number} millis`;
}

export const productionRetry: PublishRetryPolicy = {
  times: 8,
  base: "3000 millis",
  cap: "60000 millis",
};

export const PublishRetry = Context.Reference<PublishRetryPolicy>(
  "Ratcast/PublishRetry",
  { defaultValue: () => productionRetry }
);

export const isTransient = Schema.is(ObjectStoreUnavailable);

export const nominalSchedule = (policy: PublishRetryPolicy) =>
  Schedule.min([
    Schedule.exponential(policy.base),
    Schedule.spaced(policy.cap),
  ]);

export const retrySchedule = (policy: PublishRetryPolicy) =>
  nominalSchedule(policy).pipe(Schedule.jittered);
