import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { GrantRecord, grantLedger } from "./Grant.values.ts";
import {
  GrantIssued,
  GrantIssueRefused,
  IssueGrant,
} from "./IssueGrant.command.ts";
import {
  GrantRevoked,
  RevokeGrant,
  UnknownGrant,
} from "./RevokeGrant.command.ts";

const maxGrantLifetimeMs = 30 * 24 * 60 * 60 * 1000;

const grantLimit = 256;

const GrantState = Schema.Array(GrantRecord);

export class Grant extends Domain.Aggregate(
  "Grant",
  {
    id: Schema.Literal(grantLedger),
    state: GrantState,
    initial: [],
    commands: [IssueGrant, RevokeGrant],
    decide: {
      IssueGrant: (state, { grant }, { now }) => {
        const issuedAt = DateTime.toEpochMillis(now);

        return grant.revoked ||
          grant.expiresAt <= issuedAt ||
          grant.expiresAt - issuedAt > maxGrantLifetimeMs ||
          state.filter(({ expiresAt }) => expiresAt > issuedAt).length >=
            grantLimit ||
          state.some(
            (existing) =>
              existing.id === grant.id || existing.hash === grant.hash
          )
          ? new GrantIssueRefused()
          : [new GrantIssued({ grant, issuedAt })];
      },
      RevokeGrant: (state, { id }) => {
        const grant = state.find((entry) => entry.id === id);

        if (grant === undefined) {
          return new UnknownGrant();
        }

        return grant.revoked ? [] : [new GrantRevoked({ id })];
      },
    },
    evolve: {
      GrantIssued: (state, { grant, issuedAt }): typeof GrantState.Type => [
        ...(issuedAt === undefined
          ? state
          : state.filter(({ expiresAt }) => expiresAt > issuedAt)),
        grant,
      ],
      GrantRevoked: (state, { id }): typeof GrantState.Type =>
        state.map((grant) =>
          grant.id === id ? { ...grant, revoked: true } : grant
        ),
    },
  },
  {
    description:
      "The installation's agent grants. Reads of this ledger, not projections, decide authentication.",
  }
) {}
