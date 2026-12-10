import { AgentEditsReviewed, UnreviewedAgentEdits } from "./AgentReview.ts";
import { pendingAgentVersions } from "./Editorial.ts";
import type { PodcastState } from "./PodcastState.ts";
import type { ReleaseId } from "./Values.ts";

type State = typeof PodcastState.Type;

export const refuseUnreviewed = (state: State, episodeId: string) => {
  const edit = state.unreviewed?.find((row) => row.episodeId === episodeId);

  return edit === undefined
    ? undefined
    : new UnreviewedAgentEdits({ episodeIds: [edit.episodeId] });
};

export const reviewWorking = (
  state: State,
  command: {
    readonly releaseId: typeof ReleaseId.Type;
    readonly acceptAgentEdits?: boolean | undefined;
  }
) => {
  const versions = pendingAgentVersions(state);

  const review =
    command.acceptAgentEdits === true
      ? new AgentEditsReviewed({
          releaseId: command.releaseId,
          mode: "explicit",
          versions,
        })
      : new UnreviewedAgentEdits({
          episodeIds: versions.map(({ episodeId }) => episodeId),
        });

  return versions.length === 0 ? undefined : review;
};

export const evolveReview = (
  state: State,
  event: AgentEditsReviewed
): State => ({
  ...state,
  unreviewed: (state.unreviewed ?? []).flatMap((edit) => {
    const version = event.versions.find(
      ({ episodeId }) => episodeId === edit.episodeId
    );

    if (version === undefined) {
      return [edit];
    }

    if (edit.fingerprint === version.fingerprint) {
      return [];
    }

    const approved = state.preparations
      ?.find(({ releaseId }) => releaseId === event.releaseId)
      ?.snapshot?.episodes.find(({ id }) => id === edit.episodeId);

    if (approved === undefined || event.mode !== "prepared") {
      return [edit];
    }

    return [{ ...edit, previous: approved }];
  }),
});
