import * as Schema from "effect/Schema";

import { AgentVersion, UnreviewedEdit } from "./AgentReview.ts";
import { AgentReceipt } from "./Editorial.commands.ts";
import {
  EpisodeId,
  Episode,
  EpochMillis,
  MediaKey,
  ReleaseId,
  PublicBase,
  ShowSettings,
  Snapshot,
} from "./Values.ts";

export const ReleaseStatus = Schema.Literals([
  "pending",
  "exhausted",
  "committed",
  "abandoned",
]);

export const Release = Schema.Struct({
  releaseId: ReleaseId,
  generation: Schema.Int,
  dueAt: EpochMillis,
  status: ReleaseStatus,
  round: Schema.Int,
  reason: Schema.NullOr(Schema.String),
  announceBase: Schema.optional(PublicBase),
  snapshot: Schema.NullOr(Snapshot),
});

export const ScheduleIntent = Schema.Struct({
  releaseId: ReleaseId,
  dueAt: EpochMillis,
  outcome: Schema.Literals([
    "waiting",
    "accepted",
    "skipped",
    "cancelled",
    "blocked",
  ]),
  reason: Schema.optional(Schema.String),
});

export const FirstRelease = Schema.Struct({
  episodeId: EpisodeId,
  at: EpochMillis,
});

export const Preparation = Schema.Struct({
  releaseId: ReleaseId,
  base: Schema.Int,
  agentVersions: Schema.optional(Schema.Array(AgentVersion)),
  snapshot: Schema.NullOr(Snapshot),
});

export const PodcastState = Schema.Struct({
  preparations: Schema.optional(Schema.Array(Preparation)),
  withdrawn: Schema.optional(Schema.Array(EpisodeId)),
  agentReceipts: Schema.optional(Schema.Array(AgentReceipt)),
  unreviewed: Schema.optional(Schema.Array(UnreviewedEdit)),
  discardedPreparations: Schema.optional(Schema.Array(ReleaseId)),
  mediaOwners: Schema.optional(
    Schema.Array(
      Schema.Struct({ key: MediaKey, episodeId: Schema.NullOr(EpisodeId) })
    )
  ),
  settings: Schema.NullOr(ShowSettings),
  episodes: Schema.Array(Episode),
  releases: Schema.Array(Release),
  live: Schema.Int,
  announceAfter: Schema.optional(Schema.Int),
  manifest: Schema.NullOr(Snapshot),
  schedules: Schema.Array(ScheduleIntent),
  firstReleased: Schema.Array(FirstRelease),
});

export const emptyPodcast: typeof PodcastState.Type = {
  settings: null,
  episodes: [],
  releases: [],
  live: 0,
  manifest: null,
  schedules: [],
  firstReleased: [],
};
