import * as Domain from "@alchemy.run/domain";

import { Ratcast } from "./Ratcast.model.ts";

export class OperatorApi extends Domain.Api(
  "RatcastOperatorApi",
  {
    model: Ratcast,
    commands: [
      "CreateShow",
      "PutEpisode",
      "Publish",
      "SchedulePublish",
      "Redrive",
      "Abandon",
      "UpdateShow",
      "PrepareRelease",
      "Discard",
      "DiscardAgentEdit",
      "CancelSchedule",
      "CorrectEpisode",
      "WithdrawEpisode",
    ],
    views: ["ShowStatus"],
    streams: [],
    queries: [],
  },
  {
    description:
      "Operator access: create or update a show, put episodes, publish or schedule a release, redrive or abandon a stuck one, and read show status.",
  }
) {}
