import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { GrantId, grantLedger } from "./Grant.values.ts";

export class GrantRevoked extends Domain.Event("GrantRevoked", {
  id: GrantId,
}) {}

export class UnknownGrant extends Domain.Rejection(
  "UnknownGrant",
  {},
  { httpApiStatus: 404 }
) {}

export class RevokeGrant extends Domain.Command("RevokeGrant", {
  target: Schema.Literal(grantLedger),
  input: { id: GrantId },
  events: [GrantRevoked],
  rejects: [UnknownGrant],
}) {}
