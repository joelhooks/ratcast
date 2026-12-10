import * as Domain from "@alchemy.run/domain";

import { OperatorToken } from "../Operator.middleware.ts";
import { UnknownEpisode } from "./CorrectEpisode.command.ts";
import { ShowSlug } from "./Podcast.id.ts";
import { EpisodeId } from "./Values.ts";

export class EpisodeWithdrawn extends Domain.Event("EpisodeWithdrawn", {
  episodeId: EpisodeId,
}) {}

export class WithdrawEpisode extends Domain.Command("WithdrawEpisode", {
  target: ShowSlug,
  middleware: [OperatorToken],
  input: { episodeId: EpisodeId },
  events: [EpisodeWithdrawn],
  rejects: [UnknownEpisode],
}) {}
