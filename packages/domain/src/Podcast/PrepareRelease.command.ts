import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { OperatorToken } from "../Operator.middleware.ts";
import { AgentVersion } from "./AgentReview.ts";
import { NothingToPublish } from "./NothingToPublish.rejection.ts";
import { ShowSlug } from "./Podcast.id.ts";
import { PreparationLimit } from "./PreparationLimit.rejection.ts";
import { ReleaseIdTaken } from "./ReleaseIdTaken.rejection.ts";
import { UnknownShow } from "./UnknownShow.rejection.ts";
import { ReleaseId, Snapshot } from "./Values.ts";

export const ReleaseInput = { releaseId: ReleaseId };

export class ReleasePrepared extends Domain.Event("ReleasePrepared", {
  ...ReleaseInput,
  snapshot: Snapshot,
  base: Schema.Int,
  agentVersions: Schema.optional(Schema.Array(AgentVersion)),
}) {}

export class ReleaseConflict extends Domain.Rejection(
  "ReleaseConflict",
  {},
  {
    httpApiStatus: 409,
    description:
      "This release has moved on; prepare a new release id against the current feed.",
  }
) {}

export class PrepareRelease extends Domain.Command("PrepareRelease", {
  target: ShowSlug,
  middleware: [OperatorToken],
  input: ReleaseInput,
  events: [ReleasePrepared],
  rejects: [
    UnknownShow,
    ReleaseIdTaken,
    NothingToPublish,
    ReleaseConflict,
    PreparationLimit,
  ],
}) {}
