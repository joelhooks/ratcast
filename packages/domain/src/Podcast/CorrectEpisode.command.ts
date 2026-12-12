import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { OperatorToken } from "../Operator.middleware.ts";
import { UnreviewedAgentEdits } from "./AgentReview.ts";
import { EpisodeIdentityConflict } from "./EpisodeIdentityConflict.rejection.ts";
import { ShowSlug } from "./Podcast.id.ts";
import { EpisodePut } from "./PutEpisode.command.ts";
import { UnknownShow } from "./UnknownShow.rejection.ts";
import { EpisodeId, MediaKey, Text } from "./Values.ts";

export const Correction = Schema.Struct({
  title: Schema.optional(Text(255)),
  notes: Schema.optional(Text(4000)),
  chaptersKey: Schema.optional(Schema.NullOr(MediaKey)),
  explicit: Schema.optional(Schema.Boolean),
}).check(
  Schema.makeFilter(
    ({ title, notes, chaptersKey, explicit }) =>
      title !== undefined ||
      notes !== undefined ||
      chaptersKey !== undefined ||
      explicit !== undefined ||
      "Supply at least one correction."
  )
);

export class UnknownEpisode extends Domain.Rejection(
  "UnknownEpisode",
  {},
  { httpApiStatus: 404 }
) {}

export class CorrectEpisode extends Domain.Command("CorrectEpisode", {
  target: ShowSlug,
  middleware: [OperatorToken],
  input: { episodeId: EpisodeId, correction: Correction },
  events: [EpisodePut],
  rejects: [
    UnknownEpisode,
    UnreviewedAgentEdits,
    EpisodeIdentityConflict,
    UnknownShow,
  ],
}) {}
