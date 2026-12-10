import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { OperatorToken } from "../Operator.middleware.ts";
import { ShowSlug } from "./Podcast.id.ts";
import { UnknownRelease } from "./UnknownRelease.rejection.ts";
import { ReleaseId } from "./Values.ts";

export class ReleaseRedriven extends Domain.Event("ReleaseRedriven", {
  releaseId: ReleaseId,
  round: Schema.Int,
}) {}

export class NotExhausted extends Domain.Rejection(
  "NotExhausted",
  { status: Schema.String },
  {
    httpApiStatus: 409,
    description: "Only an exhausted release can be redriven.",
  }
) {}

export class Redrive extends Domain.Command(
  "Redrive",
  {
    target: ShowSlug,
    middleware: [OperatorToken],
    input: { releaseId: ReleaseId },
    events: [ReleaseRedriven],
    rejects: [UnknownRelease, NotExhausted],
  },
  {
    description:
      "Start a fresh publish round for an exhausted release, after its fault is fixed.",
  }
) {}
