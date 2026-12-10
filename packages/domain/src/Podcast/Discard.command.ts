import * as Domain from "@alchemy.run/domain";

import { OperatorToken } from "../Operator.middleware.ts";
import { ShowSlug } from "./Podcast.id.ts";
import { ReleaseConflict, ReleaseInput } from "./PrepareRelease.command.ts";
import { UnknownRelease } from "./UnknownRelease.rejection.ts";

export class PreparationDiscarded extends Domain.Event(
  "PreparationDiscarded",
  ReleaseInput
) {}

export class Discard extends Domain.Command("Discard", {
  target: ShowSlug,
  middleware: [OperatorToken],
  input: ReleaseInput,
  events: [PreparationDiscarded],
  rejects: [UnknownRelease, ReleaseConflict],
}) {}
