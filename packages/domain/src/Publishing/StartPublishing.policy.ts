import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";

import { ReleaseAbandoned } from "../Podcast/Abandon.command.ts";
import { ReleaseCommitted } from "../Podcast/Commit.command.ts";
import { nextToPublish, sagaKey } from "../Podcast/Planning.ts";
import { Podcast } from "../Podcast/Podcast.aggregate.ts";
import { ReleaseRedriven } from "../Podcast/Redrive.command.ts";
import { ReleaseAccepted } from "../Podcast/ReleaseAccepted.ts";
import { RoundRestarted } from "../Podcast/RestartRound.command.ts";
import { PublishRelease } from "./PublishRelease.saga.ts";

export class StartPublishing extends Domain.Policy(
  "StartPublishing",
  {
    from: Podcast,
    on: [
      ReleaseAccepted,
      ReleaseCommitted,
      ReleaseRedriven,
      ReleaseAbandoned,
      RoundRestarted,
    ],
  },
  {
    description:
      "Start the publish round of the next pending generation. The reconciler does the same on a timer, so a lost delivery only delays it.",
  }
) {}

export const StartPublishingLive = StartPublishing.toLayer(
  Effect.gen(function* startPublishingHandlers() {
    const podcasts = yield* Podcast;
    const runs = yield* PublishRelease;

    return ({ source }) =>
      Effect.gen(function* startNext() {
        const next = nextToPublish(yield* podcasts.get(source.id));

        if (next === undefined || next.snapshot === null) {
          return;
        }

        yield* runs.start(sagaKey(source.id, next), {
          show: source.id,
          releaseId: next.releaseId,
          round: next.round,
          snapshot: next.snapshot,
        });
      });
  })
);
