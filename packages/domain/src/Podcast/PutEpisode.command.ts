import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { GrantId } from "../Grant/Grant.values.ts";
import { OperatorToken } from "../Operator.middleware.ts";
import { UnreviewedAgentEdits } from "./AgentReview.ts";
import { EpisodeIdentityConflict } from "./EpisodeIdentityConflict.rejection.ts";
import { FuturePublicationDate } from "./FuturePublicationDate.rejection.ts";
import { ShowSlug } from "./Podcast.id.ts";
import { UnknownShow } from "./UnknownShow.rejection.ts";
import { Episode } from "./Values.ts";

export class EpisodePut extends Domain.Event("EpisodePut", {
  episode: Episode,
  agent: Schema.optional(
    Schema.Struct({ grantId: GrantId, fingerprint: Schema.String })
  ),
}) {}

export class PublishedTextProtected extends Domain.Rejection(
  "PublishedTextProtected",
  {}
) {}

export class PutEpisode extends Domain.Command(
  "PutEpisode",
  {
    target: ShowSlug,
    middleware: [OperatorToken],
    input: {
      episode: Episode,
      importPolicy: Schema.optional(
        Schema.Literals(["protect-corrections", "overwrite-corrections"])
      ),
    },
    events: [EpisodePut],
    rejects: [
      UnknownShow,
      EpisodeIdentityConflict,
      UnreviewedAgentEdits,
      PublishedTextProtected,
      FuturePublicationDate,
    ],
  },
  {
    description:
      "Add or replace an episode in the working index. Nothing reaches the feed until a release.",
  }
) {}
