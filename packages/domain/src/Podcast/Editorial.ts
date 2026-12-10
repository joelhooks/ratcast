import * as DateTime from "effect/DateTime";
import * as Match from "effect/Match";
import * as Schema from "effect/Schema";

import { NotWaiting, ScheduleCancelled } from "./CancelSchedule.command.ts";
import {
  AgentCommandRecorded,
  CommandKeyConflict,
} from "./Editorial.commands.ts";
import type { AgentEdit } from "./Editorial.commands.ts";
import { EpisodeIdentityConflict } from "./EpisodeIdentityConflict.rejection.ts";
import { conflictsWithOwner } from "./EpisodeOwnership.ts";
import { NothingToPublish } from "./NothingToPublish.rejection.ts";
import { awaiting, findRelease, findSchedule, freeze } from "./Planning.ts";
import type { ShowSlug } from "./Podcast.id.ts";
import type { PodcastState } from "./PodcastState.ts";
import { PreparationLimit } from "./PreparationLimit.rejection.ts";
import { ReleaseConflict, ReleasePrepared } from "./PrepareRelease.command.ts";
import { EpisodePut } from "./PutEpisode.command.ts";
import { ReleaseIdTaken } from "./ReleaseIdTaken.rejection.ts";
import { UnknownRelease } from "./UnknownRelease.rejection.ts";
import { UnknownShow } from "./UnknownShow.rejection.ts";
import type { Episode, ReleaseId } from "./Values.ts";

type State = typeof PodcastState.Type;

interface ReleaseRef {
  readonly releaseId: typeof ReleaseId.Type;
}

interface Context {
  readonly id: typeof ShowSlug.Type;
  readonly now: DateTime.Utc;
}

export const isEpisodePut = Schema.is(EpisodePut);

export const isReleasePrepared = Schema.is(ReleasePrepared);

export const isScheduleCancelled = Schema.is(ScheduleCancelled);

export const openPreparationLimit = 5;

export const receiptLimit = 256;

export const pendingAgentVersions = (state: State) =>
  (state.unreviewed ?? [])
    .filter(({ episodeId }) => !(state.withdrawn ?? []).includes(episodeId))
    .map(({ episodeId, fingerprint }) => ({ episodeId, fingerprint }));

export const findPreparation = (
  state: State,
  releaseId: typeof ReleaseId.Type
) => state.preparations?.find((row) => row.releaseId === releaseId);

export const prepare = (
  state: State,
  { releaseId }: ReleaseRef,
  { id, now }: Context
) => {
  if (state.settings === null) {
    return new UnknownShow();
  }

  if (
    findPreparation(state, releaseId) !== undefined ||
    (state.discardedPreparations ?? []).includes(releaseId) ||
    findRelease(state, releaseId) !== undefined ||
    findSchedule(state, releaseId) !== undefined
  ) {
    return new ReleaseIdTaken();
  }

  if (
    (state.preparations ?? []).filter(({ snapshot }) => snapshot !== null)
      .length >= openPreparationLimit
  ) {
    return new PreparationLimit();
  }

  if (awaiting(state).length > 0) {
    return new ReleaseConflict();
  }

  const snapshot = freeze(state, id, DateTime.toEpochMillis(now));

  return snapshot === null
    ? new NothingToPublish()
    : new ReleasePrepared({
        releaseId,
        snapshot,
        base: state.live,
        agentVersions: pendingAgentVersions(state),
      });
};

export const cancelSchedule = (state: State, { releaseId }: ReleaseRef) => {
  const schedule = findSchedule(state, releaseId);

  if (schedule === undefined) {
    return new UnknownRelease();
  }

  return schedule.outcome === "waiting"
    ? new ScheduleCancelled({ releaseId })
    : new NotWaiting();
};

export const putEpisode = (
  state: State,
  episode: typeof Episode.Type,
  agent?: (typeof EpisodePut.Type)["agent"]
) => {
  if (state.settings === null) {
    return new UnknownShow();
  }

  const previous = state.episodes.find(
    (candidate) => candidate.id === episode.id
  );

  if (
    (state.withdrawn ?? []).includes(episode.id) ||
    conflictsWithOwner(state, episode)
  ) {
    return new EpisodeIdentityConflict();
  }

  const frozen =
    state.firstReleased.some(({ episodeId }) => episodeId === episode.id) ||
    (state.preparations ?? []).some(
      ({ snapshot }) =>
        snapshot?.episodes.some(({ id }) => id === episode.id) === true
    );

  if (
    (frozen || agent !== undefined) &&
    previous !== undefined &&
    (previous.guid !== episode.guid ||
      previous.audioKey !== episode.audioKey ||
      previous.audioType !== episode.audioType ||
      previous.length !== episode.length)
  ) {
    return new EpisodeIdentityConflict();
  }

  return new EpisodePut(agent === undefined ? { episode } : { episode, agent });
};

export const agentEdit = (
  state: State,
  { action, receipt }: AgentEdit,
  context: Context
) => {
  const previous = state.agentReceipts?.find(({ key }) => key === receipt.key);

  if (previous !== undefined) {
    return previous.fingerprint === receipt.fingerprint
      ? []
      : new CommandKeyConflict();
  }

  const result = Match.valueTags(action, {
    PutEpisode: ({ episode }) => {
      const { publishedAt: _, ...draft } = episode;

      const publishedAt = state.episodes.find(
        ({ id }) => id === draft.id
      )?.publishedAt;

      return putEpisode(
        state,
        publishedAt === undefined ? draft : { ...draft, publishedAt },
        {
          grantId: receipt.grantId,
          fingerprint: receipt.fingerprint,
        }
      );
    },
    PrepareRelease: (input) => prepare(state, input, context),
    CancelSchedule: (input) => cancelSchedule(state, input),
  });

  if (
    isEpisodePut(result) ||
    isReleasePrepared(result) ||
    isScheduleCancelled(result)
  ) {
    return [result, new AgentCommandRecorded({ receipt })];
  }

  return result;
};
