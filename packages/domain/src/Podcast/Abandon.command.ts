import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { OperatorToken } from "../Operator.middleware.ts";
import { ShowSlug } from "./Podcast.id.ts";
import { UnknownRelease } from "./UnknownRelease.rejection.ts";
import { ReleaseId } from "./Values.ts";

export class ReleaseAbandoned extends Domain.Event("ReleaseAbandoned", {
  releaseId: ReleaseId,
  generation: Schema.Int,
}) {}

export class NotAbandonable extends Domain.Rejection(
  "NotAbandonable",
  { status: Schema.String },
  {
    httpApiStatus: 409,
    description:
      "Exhausted releases can be abandoned. A stuck pending release requires explicit confirmation.",
  }
) {}

export class Abandon extends Domain.Command(
  "Abandon",
  {
    target: ShowSlug,
    middleware: [OperatorToken],
    input: {
      releaseId: ReleaseId,
      stuckPending: Schema.optional(Schema.Boolean),
    },
    events: [ReleaseAbandoned],
    rejects: [UnknownRelease, NotAbandonable],
  },
  {
    description:
      "Give up on a pending or exhausted release. Its generation number is never reused; later releases commit past the gap.",
  }
) {}
