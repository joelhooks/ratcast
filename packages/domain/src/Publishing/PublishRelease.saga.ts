import * as Domain from "@alchemy.run/domain";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Activity from "effect/workflow/Activity";
import * as DurableClock from "effect/workflow/DurableClock";

import { Commit } from "../Podcast/Commit.command.ts";
import { MarkExhausted } from "../Podcast/MarkExhausted.command.ts";
import { Podcast } from "../Podcast/Podcast.aggregate.ts";
import { ShowSlug } from "../Podcast/Podcast.id.ts";
import { ReleaseId, Snapshot } from "../Podcast/Values.ts";
import { Announce } from "./Announce.external.ts";
import {
  FeedMismatch,
  MediaUnverified,
  ObjectStoreUnavailable,
} from "./PublishFailure.ts";
import { isTransient, PublishRetry, retrySchedule } from "./PublishRetry.ts";
import { ReleaseObjects } from "./ReleaseObjects.external.ts";

export class PublishRelease extends Domain.Saga(
  "PublishRelease",
  {
    key: Schema.String,
    input: {
      show: ShowSlug,
      releaseId: ReleaseId,
      round: Schema.Int,
      snapshot: Snapshot,
    },
  },
  {
    description:
      "One publish round of one release: HEAD-verify media, write the generation's feed once, then commit it on Podcast. Only an unavailable object store is retried; anything else exhausts the round.",
  }
) {}

const PublishError = Schema.Union([
  ObjectStoreUnavailable,
  MediaUnverified,
  FeedMismatch,
]);

const imageTypes = ["image/png", "image/jpeg"];

export const PublishReleaseLive = PublishRelease.toLayer(
  Effect.gen(function* publishReleaseHandlers() {
    const objects = yield* ReleaseObjects;
    const announce = yield* Announce;
    const podcasts = yield* Podcast;
    const policy = yield* PublishRetry;

    const retries = {
      times: policy.times,
      schedule: retrySchedule(policy),
      while: isTransient,
    };

    return ({ show, releaseId, round, snapshot }) =>
      Effect.gen(function* publishRound() {
        const media = [
          { key: snapshot.show.coverKey, length: null, types: imageTypes },
          ...snapshot.episodes.flatMap((episode) => {
            const audio = {
              key: episode.audioKey,
              length: episode.length,
              types: [episode.audioType],
            };

            const chapters =
              episode.chaptersKey === null || episode.chaptersKey === undefined
                ? []
                : [
                    {
                      key: episode.chaptersKey,
                      length: null,
                      types: ["application/json+chapters"],
                    },
                  ];

            const transcripts = (episode.transcripts ?? []).map(
              ({ key, type }) => ({ key, length: null, types: [type] })
            );

            return [audio, ...chapters, ...transcripts];
          }),
        ];

        const verify = Activity.make({
          name: "verify-media",
          error: PublishError,
          execute: Effect.gen(function* verifyAll() {
            for (const item of media) {
              yield* objects.verifyMedia({ show, ...item });
            }
          }),
        }).pipe(Activity.retry(retries));

        const feed = Activity.make({
          name: "feed",
          error: PublishError,
          execute: Effect.gen(function* ensureFeed() {
            if ((yield* objects.headFeed({ snapshot })).present) {
              return yield* Effect.void;
            }

            yield* objects.putFeed({ snapshot });
            const after = yield* objects.headFeed({ snapshot });

            return after.present
              ? yield* Effect.void
              : yield* new ObjectStoreUnavailable({
                  operation: "verify write",
                  message: "the feed object was not visible after its put",
                });
          }),
        }).pipe(Activity.retry(retries));

        const outcome = yield* verify.pipe(Effect.andThen(feed), Effect.result);

        if (Result.isFailure(outcome)) {
          const reason = `${outcome.failure._tag}: ${outcome.failure.message}`;

          yield* Activity.make({
            name: "exhausted",
            execute: podcasts
              .send(show, new MarkExhausted({ releaseId, round, reason }), {
                commandId: `exhausted:${show}:${releaseId}:${round}`,
              })
              .pipe(Effect.asVoid),
          });

          return;
        }

        yield* Activity.make({
          name: "commit",
          execute: podcasts
            .send(
              show,
              new Commit({ releaseId, generation: snapshot.generation }),
              { commandId: `commit:${show}:${releaseId}:${round}` }
            )
            .pipe(
              Effect.asVoid,
              Effect.catchTag("StaleGeneration", () => Effect.void)
            ),
        });

        yield* Activity.make({
          name: "announce",
          execute: Effect.gen(function* afterCommit() {
            const state = yield* podcasts.get(show);

            if (
              state.releases.some(
                (release) =>
                  release.releaseId === releaseId &&
                  release.generation === snapshot.generation &&
                  release.status === "committed"
              )
            ) {
              yield* announce.committed({
                slug: show,
                generation: snapshot.generation,
                publicBase: snapshot.show.publicBase,
              });
            }
          }).pipe(
            Effect.catchCause(() =>
              Effect.logWarning(
                "Ratcast announce deferred",
                show,
                snapshot.generation
              )
            )
          ),
        });
      }).pipe(
        Effect.provideService(DurableClock.InMemoryThreshold, Duration.zero)
      );
  })
);
