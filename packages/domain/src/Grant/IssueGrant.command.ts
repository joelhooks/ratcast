import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { GrantRecord, grantLedger } from "./Grant.values.ts";

export class GrantIssued extends Domain.Event("GrantIssued", {
  grant: GrantRecord,
  issuedAt: Schema.optional(Schema.Int),
}) {}

export class GrantIssueRefused extends Domain.Rejection(
  "GrantIssueRefused",
  {},
  {
    httpApiStatus: 409,
    description:
      "Grants must expire within 30 days. At most 256 unexpired grants are retained.",
  }
) {}

export class IssueGrant extends Domain.Command("IssueGrant", {
  target: Schema.Literal(grantLedger),
  input: { grant: GrantRecord },
  events: [GrantIssued],
  rejects: [GrantIssueRefused],
}) {}
