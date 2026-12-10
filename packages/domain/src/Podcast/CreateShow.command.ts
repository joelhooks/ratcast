import * as Domain from "@alchemy.run/domain";

import { OperatorToken } from "../Operator.middleware.ts";
import { ShowSlug } from "./Podcast.id.ts";
import { ShowSettings } from "./Values.ts";

export class ShowCreated extends Domain.Event("ShowCreated", {
  settings: ShowSettings,
}) {}

export class ShowExists extends Domain.Rejection(
  "ShowExists",
  {},
  {
    httpApiStatus: 409,
    description:
      "The show already exists with different settings. Change them with UpdateShow.",
  }
) {}

export class CreateShow extends Domain.Command(
  "CreateShow",
  {
    target: ShowSlug,
    middleware: [OperatorToken],
    input: { settings: ShowSettings },
    events: [ShowCreated],
    rejects: [ShowExists],
  },
  {
    description:
      "Create a show with its channel settings. Repeating the same settings is a no-op.",
  }
) {}
