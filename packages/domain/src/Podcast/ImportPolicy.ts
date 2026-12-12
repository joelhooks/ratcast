import type { PodcastState } from "./PodcastState.ts";
import type { Episode } from "./Values.ts";

type ImportHistory = Pick<
  typeof PodcastState.Type,
  "firstReleased" | "withdrawn"
> & {
  readonly episodes: readonly Pick<
    typeof Episode.Type,
    "id" | "title" | "notes" | "explicit"
  >[];
};

export const importBlock = (
  state: ImportHistory,
  episode: Pick<typeof Episode.Type, "id" | "title" | "notes" | "explicit">,
  overwriteCorrections: boolean
) => {
  if (state.withdrawn?.includes(episode.id) === true) {
    return "withdrawn";
  }

  const previous = state.episodes.find(({ id }) => id === episode.id);

  if (
    !overwriteCorrections &&
    previous !== undefined &&
    state.firstReleased.some(({ episodeId }) => episodeId === episode.id) &&
    (previous.title !== episode.title ||
      previous.notes !== episode.notes ||
      previous.explicit !== episode.explicit)
  ) {
    return "published-correction";
  }

  return null;
};
