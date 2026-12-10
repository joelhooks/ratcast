import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { ActivateScheduled } from "../Podcast/ActivateScheduled.command.ts";
import { ScheduleCancelled } from "../Podcast/CancelSchedule.command.ts";
import { isScheduleCancelled } from "../Podcast/Editorial.ts";
import { findSchedule } from "../Podcast/Planning.ts";
import { Podcast } from "../Podcast/Podcast.aggregate.ts";
import { PublishScheduled } from "../Podcast/SchedulePublish.command.ts";

export class ArmSchedule extends Domain.Policy(
  "ArmSchedule",
  { from: Podcast, on: [PublishScheduled, ScheduleCancelled] },
  {
    description:
      "Arm Domain's scheduled ActivateScheduled for a schedule intent. The reconciler fires due intents too, so a lost arming only delays the release.",
  }
) {}

export const ArmScheduleLive = ArmSchedule.toLayer(
  Effect.gen(function* armScheduleHandlers() {
    const podcasts = yield* Podcast;

    return ({ source, event }) =>
      Effect.gen(function* applySchedule() {
        const commandId = `activate:${source.id}:${event.releaseId}`;

        if (isScheduleCancelled(event)) {
          yield* podcasts.unschedule(source.id, commandId).pipe(
            Effect.catchTags({
              AlreadyExecuted: () => Effect.void,
              AlreadyCancelled: () => Effect.void,
              NotScheduled: () => Effect.void,
            })
          );

          return;
        }

        const current = findSchedule(
          yield* podcasts.get(source.id),
          event.releaseId
        );

        if (current?.outcome !== "waiting") {
          return;
        }

        yield* podcasts.schedule(
          source.id,
          new ActivateScheduled({ releaseId: event.releaseId }),
          {
            at: DateTime.makeUnsafe(event.dueAt),
            commandId,
          }
        );
      });
  })
);
