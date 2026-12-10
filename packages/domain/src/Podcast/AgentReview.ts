import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { GrantId } from "../Grant/Grant.values.ts";
import { Episode, EpisodeId, ReleaseId } from "./Values.ts";

export const AgentVersion = Schema.Struct({
  episodeId: EpisodeId,
  fingerprint: Schema.String,
});

export const UnreviewedEdit = Schema.Struct({
  ...AgentVersion.fields,
  grantId: GrantId,
  previous: Schema.NullOr(Episode),
});

export class UnreviewedAgentEdits extends Domain.Rejection(
  "UnreviewedAgentEdits",
  {
    episodeIds: Schema.Array(EpisodeId),
  },
  {
    httpApiStatus: 409,
    description:
      "Review a prepared release, discard these episode edits, or explicitly accept agent edits.",
  }
) {}

export class AgentEditsReviewed extends Domain.Event("AgentEditsReviewed", {
  releaseId: ReleaseId,
  mode: Schema.Literals(["explicit", "prepared"]),
  versions: Schema.Array(AgentVersion),
}) {}

export class AgentEditDiscarded extends Domain.Event("AgentEditDiscarded", {
  episodeId: EpisodeId,
}) {}
