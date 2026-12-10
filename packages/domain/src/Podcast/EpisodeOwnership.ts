import type { PodcastState } from "./PodcastState.ts";
import type { Episode, Snapshot } from "./Values.ts";

export const episodeKeys = (episode: typeof Episode.Type) => [
  episode.audioKey,
  ...(episode.chaptersKey === null || episode.chaptersKey === undefined
    ? []
    : [episode.chaptersKey]),
  ...(episode.transcripts ?? []).map(({ key }) => key),
];

export const mediaOwners = (state: typeof PodcastState.Type) => {
  const snapshots = [
    state.manifest,
    ...state.releases.map(({ snapshot }) => snapshot),
    ...(state.preparations ?? []).map(({ snapshot }) => snapshot),
  ].filter((snapshot) => snapshot !== null);

  return {
    episodes: [
      ...state.episodes,
      ...(state.unreviewed ?? []).flatMap(({ previous }) =>
        previous === null ? [] : [previous]
      ),
      ...snapshots.flatMap(({ episodes }) => episodes),
    ],
    covers: [
      state.settings?.coverKey,
      ...snapshots.map(({ show }) => show.coverKey),
    ],
  };
};

export const rememberOwners = (
  state: typeof PodcastState.Type,
  snapshot: typeof Snapshot.Type | null | undefined
) => {
  const owners = new Map(
    (state.mediaOwners ?? []).map((row) => [row.key, row])
  );

  if (snapshot !== null && snapshot !== undefined) {
    owners.set(snapshot.show.coverKey, {
      key: snapshot.show.coverKey,
      episodeId: null,
    });

    for (const episode of snapshot.episodes) {
      for (const key of episodeKeys(episode)) {
        owners.set(key, { key, episodeId: episode.id });
      }
    }
  }

  return [...owners.values()];
};

export const conflictsWithOwner = (
  state: typeof PodcastState.Type,
  episode: typeof Episode.Type
) => {
  const { episodes, covers } = mediaOwners(state);
  const keys = new Set(episodeKeys(episode));

  return (
    covers.some((key) => key !== undefined && keys.has(key)) ||
    (state.mediaOwners ?? []).some(
      (owner) => owner.episodeId !== episode.id && keys.has(owner.key)
    ) ||
    episodes.some(
      (owner) =>
        owner.id !== episode.id &&
        (owner.guid === episode.guid ||
          episodeKeys(owner).some((key) => keys.has(key)))
    )
  );
};
