import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { ShowSlug } from "./Podcast.id.ts";
import { ReleaseId } from "./Values.ts";

export class RoundRestarted extends Domain.Event("RoundRestarted", {
  releaseId: ReleaseId,
  round: Schema.Int,
}) {}

export class RestartRound extends Domain.Command(
  "RestartRound",
  {
    target: ShowSlug,
    input: { releaseId: ReleaseId, round: Schema.Int },
    events: [RoundRestarted],
  },
  {
    description:
      "Open a fresh publish round for a pending release whose saga run ended without committing. Sent by the reconciler; a stale round is a no-op.",
  }
) {}
