import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { ShowSlug } from "./Podcast.id.ts";
import { ReleaseAccepted } from "./ReleaseAccepted.ts";
import { ReleaseId } from "./Values.ts";

export class ScheduleSkipped extends Domain.Event("ScheduleSkipped", {
  releaseId: ReleaseId,
  reason: Schema.String,
}) {}

export class ScheduleBlocked extends Domain.Event("ScheduleBlocked", {
  releaseId: ReleaseId,
  reason: Schema.String,
}) {}

export class ActivateScheduled extends Domain.Command(
  "ActivateScheduled",
  {
    target: ShowSlug,
    input: { releaseId: ReleaseId },
    events: [ReleaseAccepted, ScheduleSkipped, ScheduleBlocked],
  },
  {
    description:
      "Accept a scheduled release at its due time. Never refuses, so Domain can schedule it; a duplicate is a no-op.",
  }
) {}
