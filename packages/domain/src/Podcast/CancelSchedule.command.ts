import * as Domain from "@alchemy.run/domain";

import { OperatorToken } from "../Operator.middleware.ts";
import { ShowSlug } from "./Podcast.id.ts";
import { ReleaseInput } from "./PrepareRelease.command.ts";
import { UnknownRelease } from "./UnknownRelease.rejection.ts";

export class ScheduleCancelled extends Domain.Event(
  "ScheduleCancelled",
  ReleaseInput
) {}

export class NotWaiting extends Domain.Rejection(
  "NotWaiting",
  {},
  {
    httpApiStatus: 409,
    description: "Only a waiting schedule can be cancelled.",
  }
) {}

export class CancelSchedule extends Domain.Command("CancelSchedule", {
  target: ShowSlug,
  middleware: [OperatorToken],
  input: ReleaseInput,
  events: [ScheduleCancelled],
  rejects: [UnknownRelease, NotWaiting],
}) {}
