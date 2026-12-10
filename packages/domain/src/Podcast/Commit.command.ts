import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { ShowSlug } from "./Podcast.id.ts";
import { ReleaseId } from "./Values.ts";

export class ReleaseCommitted extends Domain.Event("ReleaseCommitted", {
  releaseId: ReleaseId,
  generation: Schema.Int,
}) {}

export class StaleGeneration extends Domain.Rejection(
  "StaleGeneration",
  { live: Schema.Int, requested: Schema.Int },
  {
    httpApiStatus: 409,
    description:
      "A commit moves the live generation forward to the next generation that is not abandoned, and only for a pending release.",
  }
) {}

export class Commit extends Domain.Command(
  "Commit",
  {
    target: ShowSlug,
    input: { releaseId: ReleaseId, generation: Schema.Int },
    events: [ReleaseCommitted],
    rejects: [StaleGeneration],
  },
  {
    description:
      "Make a written generation live. Sent by the publish saga after its feed object is confirmed.",
  }
) {}
