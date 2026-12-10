import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { OperatorToken } from "../Operator.middleware.ts";
import { Podcast } from "./Podcast.aggregate.ts";
import type { PodcastState } from "./PodcastState.ts";
import { ReleaseStatus, ScheduleIntent } from "./PodcastState.ts";
import { EpisodeId, EpochMillis, ReleaseId } from "./Values.ts";

const ReleaseLine = Schema.Struct({
  releaseId: ReleaseId,
  generation: Schema.Int,
  dueAt: EpochMillis,
  status: ReleaseStatus,
  round: Schema.Int,
  reason: Schema.NullOr(Schema.String),
});

const ShowStatusState = Schema.Struct({
  created: Schema.Boolean,
  episodes: Schema.Int,
  episodeIds: Schema.Array(EpisodeId),
  live: Schema.Int,
  releases: Schema.Array(ReleaseLine),
  schedules: Schema.Array(ScheduleIntent),
  preparations: Schema.optional(
    Schema.Array(
      Schema.Struct({
        releaseId: ReleaseId,
        status: Schema.Literals(["prepared", "discarded"]),
      })
    )
  ),
});

export const currentShowStatus = (
  state: typeof PodcastState.Type
): typeof ShowStatusState.Type => {
  const episodeIds = state.episodes
    .filter(({ id }) => !(state.withdrawn ?? []).includes(id))
    .map(({ id }) => id);

  return {
    created: state.settings !== null,
    episodes: episodeIds.length,
    episodeIds,
    live: state.live,
    releases: state.releases.map(
      ({ releaseId, generation, dueAt, status, round, reason }) => ({
        releaseId,
        generation,
        dueAt,
        status,
        round,
        reason,
      })
    ),
    schedules: state.schedules,
    preparations: (state.preparations ?? [])
      .filter(({ snapshot }) => snapshot !== null)
      .map(({ releaseId }) => ({ releaseId, status: "prepared" })),
  };
};

const withRelease = (
  view: typeof ShowStatusState.Type,
  releaseId: string,
  update: (line: typeof ReleaseLine.Type) => typeof ReleaseLine.Type
): typeof ShowStatusState.Type => ({
  ...view,
  releases: view.releases.map((line) =>
    line.releaseId === releaseId ? update(line) : line
  ),
});

export class ShowStatus extends Domain.View(
  "ShowStatus",
  {
    from: [Podcast],
    key: Podcast,
    middleware: [OperatorToken],
    state: ShowStatusState,
    initial: {
      created: false,
      episodes: 0,
      episodeIds: [],
      live: 0,
      releases: [],
      schedules: [],
    },
    evolve: {
      ShowCreated: (view): typeof ShowStatusState.Type => ({
        ...view,
        created: true,
      }),
      EpisodePut: (view, event): typeof ShowStatusState.Type => {
        const episodeIds = view.episodeIds.includes(event.episode.id)
          ? view.episodeIds
          : [...view.episodeIds, event.episode.id];

        return { ...view, episodeIds, episodes: episodeIds.length };
      },
      ReleasePrepared: (view, { releaseId }): typeof ShowStatusState.Type => ({
        ...view,
        preparations: [
          ...(view.preparations ?? []),
          { releaseId, status: "prepared" },
        ],
      }),
      PreparationDiscarded: (
        view,
        { releaseId }
      ): typeof ShowStatusState.Type => ({
        ...view,
        preparations: (view.preparations ?? []).filter(
          (row) => row.releaseId !== releaseId
        ),
      }),
      EpisodeWithdrawn: (view, { episodeId }): typeof ShowStatusState.Type => {
        const episodeIds = view.episodeIds.filter((id) => id !== episodeId);

        return { ...view, episodeIds, episodes: episodeIds.length };
      },
      ScheduleCancelled: (
        view,
        { releaseId }
      ): typeof ShowStatusState.Type => ({
        ...view,
        schedules: view.schedules.map((intent) =>
          intent.releaseId === releaseId
            ? { ...intent, outcome: "cancelled" }
            : intent
        ),
      }),
      PublishScheduled: (view, event): typeof ShowStatusState.Type => ({
        ...view,
        schedules: [
          ...view.schedules,
          {
            releaseId: event.releaseId,
            dueAt: event.dueAt,
            outcome: "waiting",
          },
        ],
      }),
      ScheduleSkipped: (view, event): typeof ShowStatusState.Type => ({
        ...view,
        schedules: view.schedules.map((intent) =>
          intent.releaseId === event.releaseId
            ? { ...intent, outcome: "skipped" }
            : intent
        ),
      }),
      ScheduleBlocked: (
        view,
        { releaseId, reason }
      ): typeof ShowStatusState.Type => ({
        ...view,
        schedules: view.schedules.map((intent) =>
          intent.releaseId === releaseId
            ? { ...intent, outcome: "blocked", reason }
            : intent
        ),
      }),
      ReleaseAccepted: (view, event): typeof ShowStatusState.Type => ({
        ...view,
        preparations:
          view.preparations?.filter(
            (row) => row.releaseId !== event.releaseId
          ) ?? [],
        releases: [
          ...view.releases,
          {
            releaseId: event.releaseId,
            generation: event.snapshot.generation,
            dueAt: event.snapshot.dueAt,
            status: "pending",
            round: 1,
            reason: null,
          },
        ],
        schedules: view.schedules.map((intent) =>
          intent.releaseId === event.releaseId
            ? { ...intent, outcome: "accepted" }
            : intent
        ),
      }),
      ReleaseCommitted: (view, event): typeof ShowStatusState.Type => ({
        ...withRelease(view, event.releaseId, (line) => ({
          ...line,
          status: "committed",
          reason: null,
        })),
        live: event.generation,
      }),
      ReleaseExhausted: (view, event) =>
        withRelease(view, event.releaseId, (line) => ({
          ...line,
          status: "exhausted",
          reason: event.reason,
        })),
      ReleaseRedriven: (view, event) =>
        withRelease(view, event.releaseId, (line) => ({
          ...line,
          status: "pending",
          round: event.round,
        })),
      ReleaseAbandoned: (view, event) =>
        withRelease(view, event.releaseId, (line) => ({
          ...line,
          status: "abandoned",
        })),
      RoundRestarted: (view, event) =>
        withRelease(view, event.releaseId, (line) => ({
          ...line,
          round: event.round,
        })),
    },
  },
  {
    description:
      "A show's live generation, releases with their status and exhaustion reason, and schedule intents. Reads only; Podcast decides.",
  }
) {}

export const ShowStatusLive = ShowStatus.toLayer(
  Effect.succeed(() => Effect.void)
);
