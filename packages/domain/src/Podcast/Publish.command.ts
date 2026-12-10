import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { OperatorToken } from "../Operator.middleware.ts";
import { AgentEditsReviewed, UnreviewedAgentEdits } from "./AgentReview.ts";
import { NothingToPublish } from "./NothingToPublish.rejection.ts";
import { ShowSlug } from "./Podcast.id.ts";
import { ReleaseConflict } from "./PrepareRelease.command.ts";
import { ReleaseAccepted } from "./ReleaseAccepted.ts";
import { ReleaseIdTaken } from "./ReleaseIdTaken.rejection.ts";
import { UnknownShow } from "./UnknownShow.rejection.ts";
import { ReleaseId } from "./Values.ts";

export class Publish extends Domain.Command(
  "Publish",
  {
    target: ShowSlug,
    middleware: [OperatorToken],
    input: {
      releaseId: ReleaseId,
      acceptAgentEdits: Schema.optional(Schema.Boolean),
      prepared: Schema.optional(Schema.Boolean),
    },
    events: [ReleaseAccepted, AgentEditsReviewed],
    rejects: [
      UnknownShow,
      NothingToPublish,
      ReleaseIdTaken,
      ReleaseConflict,
      UnreviewedAgentEdits,
    ],
  },
  {
    description:
      "Accept a release now. Every render input is frozen, including the due time behind lastBuildDate. Repeating a release id is a no-op.",
  }
) {}
