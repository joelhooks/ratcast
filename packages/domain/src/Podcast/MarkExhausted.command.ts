import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { ShowSlug } from "./Podcast.id.ts";
import { ReleaseId } from "./Values.ts";

export class ReleaseExhausted extends Domain.Event("ReleaseExhausted", {
  releaseId: ReleaseId,
  round: Schema.Int,
  reason: Schema.String,
}) {}

export class MarkExhausted extends Domain.Command(
  "MarkExhausted",
  {
    target: ShowSlug,
    input: { releaseId: ReleaseId, round: Schema.Int, reason: Schema.String },
    events: [ReleaseExhausted],
  },
  {
    description:
      "Record that a publish round used up its retries. The release waits for Redrive.",
  }
) {}
