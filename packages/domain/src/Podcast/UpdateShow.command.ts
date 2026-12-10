import * as Domain from "@alchemy.run/domain";

import { OperatorToken } from "../Operator.middleware.ts";
import { EpisodeIdentityConflict } from "./EpisodeIdentityConflict.rejection.ts";
import { ShowSlug } from "./Podcast.id.ts";
import { UnknownShow } from "./UnknownShow.rejection.ts";
import { ShowSettings } from "./Values.ts";

export class ShowUpdated extends Domain.Event("ShowUpdated", {
  settings: ShowSettings,
}) {}

export class UpdateShow extends Domain.Command(
  "UpdateShow",
  {
    target: ShowSlug,
    middleware: [OperatorToken],
    input: { settings: ShowSettings },
    events: [ShowUpdated],
    rejects: [UnknownShow, EpisodeIdentityConflict],
  },
  {
    description:
      "Replace a show's channel settings, publicBase included. Releases already accepted keep the settings they froze; the next release renders the new ones.",
  }
) {}
