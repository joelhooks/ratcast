import * as Domain from "@alchemy.run/domain";
import * as Layer from "effect/Layer";

import { Grant } from "./Grant/Grant.aggregate.ts";
import { Podcast } from "./Podcast/Podcast.aggregate.ts";
import { ShowStatus, ShowStatusLive } from "./Podcast/ShowStatus.view.ts";
import {
  ArmSchedule,
  ArmScheduleLive,
} from "./Publishing/ArmSchedule.policy.ts";
import {
  PublishRelease,
  PublishReleaseLive,
} from "./Publishing/PublishRelease.saga.ts";
import {
  StartPublishing,
  StartPublishingLive,
} from "./Publishing/StartPublishing.policy.ts";

export class Ratcast extends Domain.Model(
  "Ratcast",
  {
    aggregates: [Podcast, Grant],
    views: [ShowStatus],
    policies: [StartPublishing, ArmSchedule],
    sagas: [PublishRelease],
  },
  {
    description:
      "Podcast hosting: one Podcast aggregate per show, immutable feed generations, and a publish saga per release round.",
  }
) {}

export const RatcastHandlers = Layer.mergeAll(
  ShowStatusLive,
  StartPublishingLive,
  ArmScheduleLive,
  PublishReleaseLive
);
