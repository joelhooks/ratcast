import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { GrantId } from "../Grant/Grant.values.ts";
import { NotWaiting, ScheduleCancelled } from "./CancelSchedule.command.ts";
import { EpisodeIdentityConflict } from "./EpisodeIdentityConflict.rejection.ts";
import { NothingToPublish } from "./NothingToPublish.rejection.ts";
import { ShowSlug } from "./Podcast.id.ts";
import { PreparationLimit } from "./PreparationLimit.rejection.ts";
import {
  ReleaseConflict,
  ReleaseInput,
  ReleasePrepared,
} from "./PrepareRelease.command.ts";
import { EpisodePut } from "./PutEpisode.command.ts";
import { ReleaseIdTaken } from "./ReleaseIdTaken.rejection.ts";
import { UnknownRelease } from "./UnknownRelease.rejection.ts";
import { UnknownShow } from "./UnknownShow.rejection.ts";
import { Episode } from "./Values.ts";

export const AgentPut = Schema.TaggedStruct("PutEpisode", { episode: Episode });

export const AgentPrepare = Schema.TaggedStruct("PrepareRelease", ReleaseInput);

export const AgentCancel = Schema.TaggedStruct("CancelSchedule", ReleaseInput);

export const AgentAction = Schema.Union([AgentPut, AgentPrepare, AgentCancel]);

export const AgentReceipt = Schema.Struct({
  grantId: GrantId,
  key: Schema.String,
  fingerprint: Schema.String,
});

export class AgentCommandRecorded extends Domain.Event("AgentCommandRecorded", {
  receipt: AgentReceipt,
}) {}

export class CommandKeyConflict extends Domain.Rejection(
  "CommandKeyConflict",
  {},
  {
    httpApiStatus: 409,
    description: "This idempotency key was used with different input.",
  }
) {}

export class AgentEdit extends Domain.Command("AgentEdit", {
  target: ShowSlug,
  input: { action: AgentAction, receipt: AgentReceipt },
  events: [
    EpisodePut,
    ReleasePrepared,
    ScheduleCancelled,
    AgentCommandRecorded,
  ],
  rejects: [
    UnknownShow,
    ReleaseIdTaken,
    NothingToPublish,
    ReleaseConflict,
    UnknownRelease,
    NotWaiting,
    EpisodeIdentityConflict,
    PreparationLimit,
    CommandKeyConflict,
  ],
}) {}
