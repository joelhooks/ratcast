import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { OperatorToken } from "../Operator.middleware.ts";
import { AgentEditsReviewed, UnreviewedAgentEdits } from "./AgentReview.ts";
import { NothingToPublish } from "./NothingToPublish.rejection.ts";
import { ShowSlug } from "./Podcast.id.ts";
import { ReleaseIdTaken } from "./ReleaseIdTaken.rejection.ts";
import { UnknownShow } from "./UnknownShow.rejection.ts";
import { EpochMillis, ReleaseId } from "./Values.ts";

export class PublishScheduled extends Domain.Event("PublishScheduled", {
  releaseId: ReleaseId,
  dueAt: EpochMillis,
}) {}

export class SchedulePublish extends Domain.Command(
  "SchedulePublish",
  {
    target: ShowSlug,
    middleware: [OperatorToken],
    input: {
      releaseId: ReleaseId,
      dueAt: EpochMillis,
      acceptAgentEdits: Schema.optional(Schema.Boolean),
    },
    events: [PublishScheduled, AgentEditsReviewed],
    rejects: [
      UnknownShow,
      NothingToPublish,
      ReleaseIdTaken,
      UnreviewedAgentEdits,
    ],
  },
  {
    description:
      "Record a release to accept at a due time (epoch milliseconds). The intent lives on the show, so the reconciler fires it even if a scheduled wake is lost.",
  }
) {}
