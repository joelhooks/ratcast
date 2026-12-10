import * as Schema from "effect/Schema";

import { ShowSlug } from "../Podcast/Podcast.id.ts";
import { EpochMillis, Text } from "../Podcast/Values.ts";

export const grantLedger = "installation";

export const grantBearerPrefix = "rcg_";

export const GrantId = Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/u));

export const GrantAction = Schema.Literals([
  "read",
  "prepare",
  "schedule-cancel",
]);

export const GrantSpec = Schema.Struct({
  label: Text(100),
  shows: Schema.Array(ShowSlug).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(100),
    Schema.isUnique()
  ),
  actions: Schema.Array(GrantAction).check(
    Schema.isMinLength(1),
    Schema.isUnique()
  ),
  expiresAt: EpochMillis,
});

export const GrantRecord = Schema.Struct({
  ...GrantSpec.fields,
  id: GrantId,
  hash: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  revoked: Schema.Boolean,
});
