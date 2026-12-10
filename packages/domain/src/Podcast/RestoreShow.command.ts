import * as Domain from "@alchemy.run/domain";

import { ShowExists } from "./CreateShow.command.ts";
import { ShowSlug } from "./Podcast.id.ts";
import { PodcastState } from "./PodcastState.ts";

export class ShowRestored extends Domain.Event("ShowRestored", {
  state: PodcastState,
}) {}

export class RestoreShow extends Domain.Command(
  "RestoreShow",
  {
    target: ShowSlug,
    input: { state: PodcastState },
    events: [ShowRestored],
    rejects: [ShowExists],
  },
  {
    description:
      "Install a checked backup in an empty show. Only the operator restore route calls this command.",
  }
) {}
