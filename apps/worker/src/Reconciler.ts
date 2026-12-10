import type * as Cloudflare from "@alchemy.run/cloudflare";
import { ActivateScheduled } from "@ratcast/domain/Podcast/ActivateScheduled.command";
import {
  dueSchedules,
  nextToPublish,
  sagaKey,
} from "@ratcast/domain/Podcast/Planning";
import { Podcast } from "@ratcast/domain/Podcast/Podcast.aggregate";
import { ShowSlug } from "@ratcast/domain/Podcast/Podcast.id";
import { RestartRound } from "@ratcast/domain/Podcast/RestartRound.command";
import { Announce } from "@ratcast/domain/Publishing/Announce.external";
import { PublishRelease } from "@ratcast/domain/Publishing/PublishRelease.saga";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Schema from "effect/Schema";

import { mediaPrefix, showsPrefix } from "./Keys.ts";
import { PrivateObjects } from "./PrivateBucket.ts";

export const ReconcileReport = Schema.Struct({
  at: Schema.Int,
  shows: Schema.Array(Schema.String),
  activated: Schema.Array(Schema.String),
  started: Schema.Array(Schema.String),
  restarted: Schema.Array(Schema.String),
  exhausted: Schema.Array(Schema.String),
  failed: Schema.Array(Schema.String),
});

interface ShowOutcome {
  readonly activated: readonly string[];
  readonly started: readonly string[];
  readonly restarted: readonly string[];
  readonly exhausted: readonly string[];
  readonly failed: readonly string[];
}

const isSlug = Schema.is(ShowSlug);

const listSlugs = (
  client: Cloudflare.R2.ReadWriteBucketClient,
  prefix: string
) =>
  Effect.gen(function* listing() {
    const slugs = new Set<string>();
    let cursor: string | undefined;

    do {
      const page = yield* client.list(
        cursor === undefined
          ? { prefix, delimiter: "/" }
          : { prefix, delimiter: "/", cursor }
      );

      for (const folder of page.delimitedPrefixes) {
        slugs.add(folder.slice(prefix.length, -1));
      }

      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor !== undefined);

    return slugs;
  });

export const Reconciler = Effect.gen(function* makeReconciler() {
  const { client } = yield* PrivateObjects;
  const podcasts = yield* Podcast;
  const runs = yield* PublishRelease;
  const announce = yield* Announce;

  const reconcileShow = Effect.fn("Ratcast.reconcileShow")(
    function* reconcileShow(slug: typeof ShowSlug.Type, now: number) {
      const activated: string[] = [];
      const started: string[] = [];
      const restarted: string[] = [];
      let state = yield* podcasts.get(slug);

      for (const intent of dueSchedules(state, now)) {
        yield* podcasts.send(
          slug,
          new ActivateScheduled({ releaseId: intent.releaseId }),
          { commandId: `reconcile:activate:${slug}:${intent.releaseId}` }
        );
        activated.push(`${slug}/${intent.releaseId}`);
      }

      if (activated.length > 0) {
        state = yield* podcasts.get(slug);
      }

      const next = nextToPublish(state);

      if (next?.snapshot) {
        const key = sagaKey(slug, next);
        const status = yield* runs.get(key).status;

        const ended = Match.valueTags(status, {
          NotStarted: () => false,
          Running: () => false,
          Completed: () => true,
          Rejected: () => true,
          Interrupted: () => true,
          Died: () => true,
        });

        if (ended) {
          yield* podcasts.send(
            slug,
            new RestartRound({ releaseId: next.releaseId, round: next.round }),
            {
              commandId: `reconcile:restart:${slug}:${next.releaseId}:${next.round}`,
            }
          );
          restarted.push(key);
        } else {
          yield* runs.start(key, {
            show: slug,
            releaseId: next.releaseId,
            round: next.round,
            snapshot: next.snapshot,
          });
          started.push(key);
        }
      }

      if (state.manifest !== null && state.live > (state.announceAfter ?? 0)) {
        yield* announce.committed({
          slug,
          generation: state.live,
          publicBase: state.manifest.show.publicBase,
        });
      }

      const exhausted = state.releases.flatMap((release) =>
        release.status === "exhausted" ? [`${slug}/${release.releaseId}`] : []
      );

      return { activated, started, restarted, exhausted };
    }
  );

  const isolated = (slug: typeof ShowSlug.Type, now: number) =>
    reconcileShow(slug, now).pipe(
      Effect.map((outcome): ShowOutcome => ({ ...outcome, failed: [] })),
      Effect.catchCause((cause) =>
        Effect.logError("ratcast reconcile skipped a show", slug, cause).pipe(
          Effect.as<ShowOutcome>({
            activated: [],
            started: [],
            restarted: [],
            exhausted: [],
            failed: [slug],
          })
        )
      )
    );

  return Effect.fn("Ratcast.reconcile")(function* reconcile() {
    const now = yield* Clock.currentTimeMillis;

    const found = new Set([
      ...(yield* listSlugs(client, mediaPrefix)),
      ...(yield* listSlugs(client, showsPrefix)),
    ]);

    const shows = [...found].filter(isSlug).toSorted();

    // @effect-diagnostics-next-line allOfMapToForEach:off -- unicorn/no-array-for-each reads Effect.forEach's callback as an Array#forEach thisArg.
    const outcomes = yield* Effect.all(
      shows.map((slug) => isolated(slug, now))
    );

    return {
      at: now,
      shows,
      activated: outcomes.flatMap((outcome) => outcome.activated),
      started: outcomes.flatMap((outcome) => outcome.started),
      restarted: outcomes.flatMap((outcome) => outcome.restarted),
      exhausted: outcomes.flatMap((outcome) => outcome.exhausted),
      failed: outcomes.flatMap((outcome) => outcome.failed),
    };
  });
});
