import * as Domain from "@alchemy.run/domain";

import { OperatorToken } from "../Operator.middleware.ts";
import { AgentEditDiscarded } from "./AgentReview.ts";
import { ShowSlug } from "./Podcast.id.ts";
import { EpisodeId } from "./Values.ts";

export class DiscardAgentEdit extends Domain.Command("DiscardAgentEdit", {
  target: ShowSlug,
  middleware: [OperatorToken],
  input: { episodeId: EpisodeId },
  events: [AgentEditDiscarded],
}) {}
