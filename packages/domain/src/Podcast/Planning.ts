import type { ShowSlug } from "./Podcast.id.ts";
import type { PodcastState, Release } from "./PodcastState.ts";
import type { ReleaseId, ReleasedEpisode, Snapshot } from "./Values.ts";

type State = typeof PodcastState.Type;

type Row = typeof Release.Type;

type Slug = typeof ShowSlug.Type;

export const findRelease = (state: State, releaseId: typeof ReleaseId.Type) =>
  state.releases.find((release) => release.releaseId === releaseId);

export const findSchedule = (state: State, releaseId: typeof ReleaseId.Type) =>
  state.schedules.find((intent) => intent.releaseId === releaseId);

const byNewest = (
  left: typeof ReleasedEpisode.Type,
  right: typeof ReleasedEpisode.Type
) => {
  if (left.publishedAt !== right.publishedAt) {
    return right.publishedAt - left.publishedAt;
  }

  if (left.id === right.id) {
    return 0;
  }

  return left.id < right.id ? -1 : 1;
};

export const freeze = (
  state: State,
  slug: Slug,
  dueAt: number
): typeof Snapshot.Type | null => {
  if (
    state.settings === null ||
    (state.episodes.length === 0 && state.manifest === null)
  ) {
    return null;
  }

  const episodes = state.episodes
    .filter((episode) => !(state.withdrawn ?? []).includes(episode.id))
    .map((episode) => ({
      ...episode,
      publishedAt:
        state.firstReleased.find((first) => first.episodeId === episode.id)
          ?.at ??
        episode.publishedAt ??
        dueAt,
    }))
    .toSorted(byNewest);

  return {
    slug,
    generation: state.releases.length + 1,
    dueAt,
    show: state.settings,
    episodes,
  };
};

export const awaiting = (state: State) =>
  state.releases
    .filter(
      (release) =>
        release.generation > state.live && release.status !== "abandoned"
    )
    .toSorted((left, right) => left.generation - right.generation);

export const nextToPublish = (state: State): Row | undefined => {
  const [next] = awaiting(state);

  return next?.status === "pending" && next.snapshot !== null
    ? next
    : undefined;
};

export const mayCommit = (state: State, release: Row, generation: number) =>
  release.status === "pending" &&
  release.generation === generation &&
  awaiting(state)[0]?.releaseId === release.releaseId;

export const dueSchedules = (state: State, now: number) =>
  state.schedules.filter(
    (intent) => intent.outcome === "waiting" && intent.dueAt <= now
  );

export const sagaKey = (slug: Slug, release: Row) =>
  `${slug}/${release.releaseId}/${release.round}`;
