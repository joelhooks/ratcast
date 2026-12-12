import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import {
  Abandon,
  NotAbandonable,
  ReleaseAbandoned,
} from "./Abandon.command.ts";
import {
  ActivateScheduled,
  ScheduleBlocked,
  ScheduleSkipped,
} from "./ActivateScheduled.command.ts";
import {
  AgentEditDiscarded,
  AgentEditsReviewed,
  UnreviewedAgentEdits,
} from "./AgentReview.ts";
import { CancelSchedule } from "./CancelSchedule.command.ts";
import { Commit, ReleaseCommitted, StaleGeneration } from "./Commit.command.ts";
import { CorrectEpisode, UnknownEpisode } from "./CorrectEpisode.command.ts";
import { CreateShow, ShowCreated, ShowExists } from "./CreateShow.command.ts";
import { Discard, PreparationDiscarded } from "./Discard.command.ts";
import { DiscardAgentEdit } from "./DiscardAgentEdit.command.ts";
import { AgentEdit } from "./Editorial.commands.ts";
import {
  agentEdit,
  cancelSchedule,
  findPreparation,
  isEpisodePut,
  isReleasePrepared,
  isScheduleCancelled,
  prepare,
  putEpisode,
  receiptLimit,
  pendingAgentVersions,
} from "./Editorial.ts";
import { EpisodeIdentityConflict } from "./EpisodeIdentityConflict.rejection.ts";
import {
  episodeKeys,
  mediaOwners,
  rememberOwners,
} from "./EpisodeOwnership.ts";
import { FuturePublicationDate } from "./FuturePublicationDate.rejection.ts";
import { importBlock } from "./ImportPolicy.ts";
import { MarkExhausted, ReleaseExhausted } from "./MarkExhausted.command.ts";
import { NothingToPublish } from "./NothingToPublish.rejection.ts";
import {
  awaiting,
  findRelease,
  findSchedule,
  freeze,
  mayCommit,
} from "./Planning.ts";
import { ShowSlug } from "./Podcast.id.ts";
import type { Release } from "./PodcastState.ts";
import { emptyPodcast, PodcastState } from "./PodcastState.ts";
import { PrepareRelease, ReleaseConflict } from "./PrepareRelease.command.ts";
import { Publish } from "./Publish.command.ts";
import { PublishedTextProtected, PutEpisode } from "./PutEpisode.command.ts";
import { NotExhausted, Redrive, ReleaseRedriven } from "./Redrive.command.ts";
import { ReleaseAccepted } from "./ReleaseAccepted.ts";
import { ReleaseIdTaken } from "./ReleaseIdTaken.rejection.ts";
import { RestartRound, RoundRestarted } from "./RestartRound.command.ts";
import { RestoreShow, ShowRestored } from "./RestoreShow.command.ts";
import {
  evolveReview,
  refuseUnreviewed,
  reviewWorking,
} from "./ReviewDecisions.ts";
import {
  PublishScheduled,
  SchedulePublish,
} from "./SchedulePublish.command.ts";
import { UnknownRelease } from "./UnknownRelease.rejection.ts";
import { UnknownShow } from "./UnknownShow.rejection.ts";
import { ShowUpdated, UpdateShow } from "./UpdateShow.command.ts";
import {
  EpisodeWithdrawn,
  WithdrawEpisode,
} from "./WithdrawEpisode.command.ts";

const isUnreviewed = Schema.is(UnreviewedAgentEdits);

const sameSettings = (state: typeof PodcastState.Type, command: CreateShow) =>
  JSON.stringify(state.settings) === JSON.stringify(command.settings);

const updateRelease = (
  state: typeof PodcastState.Type,
  releaseId: string,
  update: (release: typeof Release.Type) => typeof Release.Type
): typeof PodcastState.Type => ({
  ...state,
  releases: state.releases.map((release) =>
    release.releaseId === releaseId ? update(release) : release
  ),
});

export class Podcast extends Domain.Aggregate(
  "Podcast",
  {
    id: ShowSlug,
    state: PodcastState,
    initial: emptyPodcast,
    commands: [
      CreateShow,
      PutEpisode,
      Publish,
      SchedulePublish,
      ActivateScheduled,
      Commit,
      MarkExhausted,
      Redrive,
      Abandon,
      RestartRound,
      UpdateShow,
      PrepareRelease,
      Discard,
      CancelSchedule,
      CorrectEpisode,
      WithdrawEpisode,
      AgentEdit,
      RestoreShow,
      DiscardAgentEdit,
    ],
    decide: {
      RestoreShow: (state, { state: restored }) =>
        state.settings === null
          ? [
              new ShowRestored({
                state: { ...restored, announceAfter: restored.live },
              }),
            ]
          : new ShowExists(),
      CreateShow: (state, command) => {
        if (state.settings === null) {
          return [new ShowCreated({ settings: command.settings })];
        }

        return sameSettings(state, command) ? [] : new ShowExists();
      },
      PutEpisode: (state, { episode, importPolicy }, { now }) => {
        if (
          episode.publishedAt !== undefined &&
          episode.publishedAt > DateTime.toEpochMillis(now)
        ) {
          return new FuturePublicationDate();
        }

        if (
          importPolicy !== undefined &&
          importBlock(
            state,
            episode,
            importPolicy === "overwrite-corrections"
          ) === "published-correction"
        ) {
          return new PublishedTextProtected();
        }

        const result =
          refuseUnreviewed(state, episode.id) ?? putEpisode(state, episode);

        return isEpisodePut(result) ? [result] : result;
      },
      PrepareRelease: (state, command, context) => {
        const result = prepare(state, command, context);

        return isReleasePrepared(result) ? [result] : result;
      },
      AgentEdit: agentEdit,
      DiscardAgentEdit: (state, { episodeId }) =>
        (state.unreviewed ?? []).some((row) => row.episodeId === episodeId)
          ? [new AgentEditDiscarded({ episodeId })]
          : [],
      CancelSchedule: (state, command) => {
        const result = cancelSchedule(state, command);

        return isScheduleCancelled(result) ? [result] : result;
      },
      Discard: (state, { releaseId }) => {
        const prepared = findPreparation(state, releaseId);

        if ((state.discardedPreparations ?? []).includes(releaseId)) {
          return [];
        }

        if (prepared === undefined) {
          return findRelease(state, releaseId) === undefined
            ? new UnknownRelease()
            : new ReleaseConflict();
        }

        return prepared.snapshot === null
          ? []
          : [new PreparationDiscarded({ releaseId })];
      },
      CorrectEpisode: (state, { episodeId, correction }) => {
        const episode = state.episodes.find((entry) => entry.id === episodeId);

        if (
          episode === undefined ||
          (state.withdrawn ?? []).includes(episodeId) ||
          !(state.manifest?.episodes ?? []).some(({ id }) => id === episodeId)
        ) {
          return new UnknownEpisode();
        }

        const result =
          refuseUnreviewed(state, episodeId) ??
          putEpisode(state, {
            ...episode,
            title: correction.title ?? episode.title,
            notes: correction.notes ?? episode.notes,
            explicit: correction.explicit ?? episode.explicit,
            chaptersKey:
              correction.chaptersKey === undefined
                ? episode.chaptersKey
                : correction.chaptersKey,
          });

        return isEpisodePut(result) ? [result] : result;
      },
      WithdrawEpisode: (state, { episodeId }) => {
        if ((state.withdrawn ?? []).includes(episodeId)) {
          return [];
        }

        return (state.manifest?.episodes ?? []).some(
          ({ id }) => id === episodeId
        )
          ? [new EpisodeWithdrawn({ episodeId })]
          : new UnknownEpisode();
      },
      Publish: (state, command, { id, now }) => {
        if (state.settings === null) {
          return new UnknownShow();
        }

        if (findRelease(state, command.releaseId) !== undefined) {
          return [];
        }

        if (
          findSchedule(state, command.releaseId) !== undefined ||
          (state.discardedPreparations ?? []).includes(command.releaseId)
        ) {
          return new ReleaseIdTaken();
        }

        const prepared = findPreparation(state, command.releaseId);

        if (prepared !== undefined) {
          return prepared.snapshot === null ||
            state.live !== prepared.base ||
            awaiting(state).length > 0 ||
            prepared.snapshot.generation !== state.releases.length + 1
            ? new ReleaseConflict()
            : [
                ...((prepared.agentVersions ?? []).length === 0
                  ? []
                  : [
                      new AgentEditsReviewed({
                        releaseId: command.releaseId,
                        mode: "prepared",
                        versions: prepared.agentVersions ?? [],
                      }),
                    ]),
                new ReleaseAccepted({
                  releaseId: command.releaseId,
                  snapshot: prepared.snapshot,
                }),
              ];
        }

        if (command.prepared === true) {
          return new ReleaseConflict();
        }

        const review = reviewWorking(state, command);

        if (isUnreviewed(review)) {
          return review;
        }

        const snapshot = freeze(state, id, DateTime.toEpochMillis(now));

        return snapshot === null
          ? new NothingToPublish()
          : [
              ...(review === undefined ? [] : [review]),
              new ReleaseAccepted({ releaseId: command.releaseId, snapshot }),
            ];
      },
      SchedulePublish: (state, command, { id }) => {
        if (state.settings === null) {
          return new UnknownShow();
        }

        const intent = findSchedule(state, command.releaseId);

        if (intent !== undefined) {
          return intent.dueAt === command.dueAt ? [] : new ReleaseIdTaken();
        }

        if (
          findRelease(state, command.releaseId) !== undefined ||
          findPreparation(state, command.releaseId) !== undefined ||
          (state.discardedPreparations ?? []).includes(command.releaseId)
        ) {
          return new ReleaseIdTaken();
        }

        const review = reviewWorking(state, command);

        if (isUnreviewed(review)) {
          return review;
        }

        return freeze(state, id, command.dueAt) === null
          ? new NothingToPublish()
          : [
              ...(review === undefined ? [] : [review]),
              new PublishScheduled({
                releaseId: command.releaseId,
                dueAt: command.dueAt,
              }),
            ];
      },
      ActivateScheduled: (state, command, { id }) => {
        const intent = findSchedule(state, command.releaseId);

        if (intent === undefined || intent.outcome !== "waiting") {
          return [];
        }

        const unreviewed = pendingAgentVersions(state);

        if (unreviewed.length > 0) {
          return [
            new ScheduleBlocked({
              releaseId: command.releaseId,
              reason: `Unreviewed agent edits: ${unreviewed.map(({ episodeId }) => episodeId).join(", ")}`,
            }),
          ];
        }

        const snapshot = freeze(state, id, intent.dueAt);

        return snapshot === null
          ? [
              new ScheduleSkipped({
                releaseId: command.releaseId,
                reason: "nothing to publish at the due time",
              }),
            ]
          : [new ReleaseAccepted({ releaseId: command.releaseId, snapshot })];
      },
      Commit: (state, command) => {
        const release = findRelease(state, command.releaseId);

        if (
          release === undefined ||
          !mayCommit(state, release, command.generation)
        ) {
          return new StaleGeneration({
            live: state.live,
            requested: command.generation,
          });
        }

        return [
          new ReleaseCommitted({
            releaseId: command.releaseId,
            generation: command.generation,
          }),
        ];
      },
      MarkExhausted: (state, command) => {
        const release = findRelease(state, command.releaseId);

        return release?.status === "pending" && release.round === command.round
          ? [
              new ReleaseExhausted({
                releaseId: command.releaseId,
                round: command.round,
                reason: command.reason,
              }),
            ]
          : [];
      },
      Redrive: (state, command) => {
        const release = findRelease(state, command.releaseId);

        if (release === undefined) {
          return new UnknownRelease();
        }

        return release.status === "exhausted"
          ? [
              new ReleaseRedriven({
                releaseId: command.releaseId,
                round: release.round + 1,
              }),
            ]
          : new NotExhausted({ status: release.status });
      },
      Abandon: (state, command) => {
        const release = findRelease(state, command.releaseId);

        if (release === undefined) {
          return new UnknownRelease();
        }

        if (release.status === "abandoned") {
          return [];
        }

        return release.status === "exhausted" ||
          (release.status === "pending" && command.stuckPending === true)
          ? [
              new ReleaseAbandoned({
                releaseId: command.releaseId,
                generation: release.generation,
              }),
            ]
          : new NotAbandonable({ status: release.status });
      },
      RestartRound: (state, command) => {
        const release = findRelease(state, command.releaseId);

        return release?.status === "pending" && release.round === command.round
          ? [
              new RoundRestarted({
                releaseId: command.releaseId,
                round: command.round + 1,
              }),
            ]
          : [];
      },
      UpdateShow: (state, command) => {
        if (state.settings === null) {
          return new UnknownShow();
        }

        if (
          (state.releases.length > 0 ||
            (state.preparations ?? []).some(
              ({ snapshot }) => snapshot !== null
            )) &&
          state.settings.publicBase !== command.settings.publicBase
        ) {
          return new EpisodeIdentityConflict();
        }

        if (
          (state.mediaOwners ?? []).some(
            ({ key, episodeId }) =>
              key === command.settings.coverKey && episodeId !== null
          ) ||
          mediaOwners(state).episodes.some((episode) =>
            episodeKeys(episode).includes(command.settings.coverKey)
          )
        ) {
          return new EpisodeIdentityConflict();
        }

        return [new ShowUpdated({ settings: command.settings })];
      },
    },
    evolve: {
      ShowRestored: (_, { state }) => state,
      ShowCreated: (state, event): typeof PodcastState.Type => ({
        ...state,
        settings: event.settings,
      }),
      EpisodePut: (state, { episode, agent }): typeof PodcastState.Type => {
        const { id } = episode;
        const edits = state.unreviewed ?? [];
        const existing = edits.find(({ episodeId }) => episodeId === id);

        const previous =
          existing === undefined
            ? (state.episodes.find((row) => row.id === id) ?? null)
            : existing.previous;

        return {
          ...state,
          episodes: [...state.episodes.filter((row) => row.id !== id), episode],
          unreviewed:
            agent === undefined
              ? edits
              : [
                  ...edits.filter(({ episodeId }) => episodeId !== id),
                  { episodeId: id, previous, ...agent },
                ],
        };
      },
      AgentEditsReviewed: evolveReview,
      AgentEditDiscarded: (state, { episodeId }): typeof PodcastState.Type => {
        const previous = state.unreviewed?.find(
          (entry) => entry.episodeId === episodeId
        )?.previous;

        return {
          ...state,
          unreviewed: (state.unreviewed ?? []).filter(
            (row) => row.episodeId !== episodeId
          ),
          episodes: state.episodes.flatMap((episode) => {
            if (episode.id !== episodeId) {
              return [episode];
            }

            return previous === null || previous === undefined
              ? []
              : [previous];
          }),
        };
      },
      ReleasePrepared: (
        state,
        { releaseId, base, snapshot, agentVersions }
      ): typeof PodcastState.Type => ({
        ...state,
        preparations: [
          ...(state.preparations ?? []).filter((row) => row.snapshot !== null),
          { releaseId, base, snapshot, agentVersions },
        ],
      }),
      PreparationDiscarded: (state, event): typeof PodcastState.Type => ({
        ...state,
        preparations: (state.preparations ?? []).filter(
          ({ releaseId, snapshot }) =>
            releaseId !== event.releaseId && snapshot !== null
        ),
        discardedPreparations: [
          ...(state.discardedPreparations ?? []),
          event.releaseId,
        ],
      }),
      ScheduleCancelled: (state, event): typeof PodcastState.Type => ({
        ...state,
        schedules: state.schedules.map((intent) =>
          intent.releaseId === event.releaseId
            ? { ...intent, outcome: "cancelled" }
            : intent
        ),
      }),
      EpisodeWithdrawn: (state, { episodeId }): typeof PodcastState.Type => ({
        ...state,
        withdrawn: [...(state.withdrawn ?? []), episodeId],
      }),
      AgentCommandRecorded: (state, { receipt }): typeof PodcastState.Type => ({
        ...state,
        agentReceipts: [...(state.agentReceipts ?? []), receipt].slice(
          -receiptLimit
        ),
      }),
      PublishScheduled: (state, event): typeof PodcastState.Type => ({
        ...state,
        schedules: [
          ...state.schedules,
          {
            releaseId: event.releaseId,
            dueAt: event.dueAt,
            outcome: "waiting",
          },
        ],
      }),
      ScheduleSkipped: (state, event): typeof PodcastState.Type => ({
        ...state,
        schedules: state.schedules.map((intent) =>
          intent.releaseId === event.releaseId
            ? { ...intent, outcome: "skipped" }
            : intent
        ),
      }),
      ScheduleBlocked: (
        state,
        { releaseId, reason }
      ): typeof PodcastState.Type => ({
        ...state,
        schedules: state.schedules.map((intent) =>
          intent.releaseId === releaseId
            ? { ...intent, outcome: "blocked", reason }
            : intent
        ),
      }),
      ReleaseAccepted: (state, event): typeof PodcastState.Type => ({
        ...state,
        preparations:
          state.preparations?.filter(
            (row) => row.releaseId !== event.releaseId
          ) ?? [],
        releases: [
          ...state.releases,
          {
            releaseId: event.releaseId,
            generation: event.snapshot.generation,
            dueAt: event.snapshot.dueAt,
            status: "pending",
            round: 1,
            reason: null,
            snapshot: event.snapshot,
          },
        ],
        schedules: state.schedules.map((intent) =>
          intent.releaseId === event.releaseId
            ? { ...intent, outcome: "accepted" }
            : intent
        ),
        firstReleased: [
          ...state.firstReleased,
          ...event.snapshot.episodes
            .filter(
              (episode) =>
                !state.firstReleased.some(
                  (first) => first.episodeId === episode.id
                )
            )
            .map((episode) => ({
              episodeId: episode.id,
              at: episode.publishedAt,
            })),
        ],
      }),
      ReleaseCommitted: (state, event): typeof PodcastState.Type => {
        const committed = findRelease(state, event.releaseId);

        return {
          ...updateRelease(state, event.releaseId, (release) => ({
            ...release,
            status: "committed",
            reason: null,
            announceBase: release.snapshot?.show.publicBase,
            snapshot: null,
          })),
          live: event.generation,
          mediaOwners: rememberOwners(state, committed?.snapshot),
          manifest: committed?.snapshot ?? state.manifest,
        };
      },
      ReleaseExhausted: (state, event): typeof PodcastState.Type =>
        updateRelease(state, event.releaseId, (release) => ({
          ...release,
          status: "exhausted",
          reason: event.reason,
        })),
      ReleaseRedriven: (state, event): typeof PodcastState.Type =>
        updateRelease(state, event.releaseId, (release) => ({
          ...release,
          status: "pending",
          round: event.round,
        })),
      ReleaseAbandoned: (state, event): typeof PodcastState.Type =>
        updateRelease(state, event.releaseId, (release) => ({
          ...release,
          status: "abandoned",
          snapshot: null,
        })),
      RoundRestarted: (state, event): typeof PodcastState.Type =>
        updateRelease(state, event.releaseId, (release) => ({
          ...release,
          round: event.round,
        })),
      ShowUpdated: (state, event): typeof PodcastState.Type => ({
        ...state,
        settings: event.settings,
      }),
    },
  },
  {
    description:
      "One show: its settings, working episode index, releases, live generation, released manifest and schedule intents. Every publishing rule is decided here in one transaction.",
  }
) {}
