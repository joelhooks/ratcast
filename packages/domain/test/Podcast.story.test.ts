import * as Domain from "@alchemy.run/domain";
import { Story } from "@alchemy.run/domain/Story";
import { it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import { expect } from "vitest";

import { Operator } from "../src/Operator.context.ts";
import {
  Abandon,
  NotAbandonable,
  ReleaseAbandoned,
} from "../src/Podcast/Abandon.command.ts";
import { ReleaseCommitted } from "../src/Podcast/Commit.command.ts";
import { CreateShow, ShowCreated } from "../src/Podcast/CreateShow.command.ts";
import { ReleaseExhausted } from "../src/Podcast/MarkExhausted.command.ts";
import { NothingToPublish } from "../src/Podcast/NothingToPublish.rejection.ts";
import { Podcast } from "../src/Podcast/Podcast.aggregate.ts";
import { Publish } from "../src/Podcast/Publish.command.ts";
import { EpisodePut, PutEpisode } from "../src/Podcast/PutEpisode.command.ts";
import { Redrive, ReleaseRedriven } from "../src/Podcast/Redrive.command.ts";
import { ReleaseAccepted } from "../src/Podcast/ReleaseAccepted.ts";
import {
  RestartRound,
  RoundRestarted,
} from "../src/Podcast/RestartRound.command.ts";
import { ShowStatus } from "../src/Podcast/ShowStatus.view.ts";
import { UnknownShow } from "../src/Podcast/UnknownShow.rejection.ts";
import { ShowUpdated, UpdateShow } from "../src/Podcast/UpdateShow.command.ts";
import { ReleaseId } from "../src/Podcast/Values.ts";
import { Announce } from "../src/Publishing/Announce.external.ts";
import {
  MediaUnverified,
  ObjectStoreUnavailable,
} from "../src/Publishing/PublishFailure.ts";
import { PublishRetry } from "../src/Publishing/PublishRetry.ts";
import type { PublishRetryPolicy } from "../src/Publishing/PublishRetry.ts";
import { ReleaseObjects } from "../src/Publishing/ReleaseObjects.external.ts";
import { Ratcast, RatcastHandlers } from "../src/Ratcast.model.ts";
import { episode, releaseId, settings, slug } from "./fixtures.ts";

const expectEvents = Story.then;

const testRetry: PublishRetryPolicy = {
  times: 3,
  base: "400 millis",
  cap: "2000 millis",
};

const story = Story.make(Ratcast, {
  layer: RatcastHandlers.pipe(
    Layer.provide(Layer.succeed(PublishRetry, testRetry))
  ),
  stub: [ReleaseObjects, Announce],
});

const announce = (generation: number, publicBase = settings.publicBase) => [
  Story.call(Announce.committed, { slug, generation, publicBase }),
  Story.succeed(Announce.committed, { delivered: [] }),
];

const renamed = { ...episode, title: "Renamed" };

const show = Podcast.ref(slug);

const dueAt = DateTime.toEpochMillis(
  DateTime.makeUnsafe("2026-12-06T17:00:00Z")
);

const snapshot = {
  slug,
  generation: 1,
  dueAt,
  show: settings,
  episodes: [{ ...episode, publishedAt: dueAt }],
};

const accepted = new ReleaseAccepted({ releaseId, snapshot });

it("has a complete model declaration", () => {
  expect(Domain.verify(Ratcast)).toEqual([]);
});

it.effect(
  "publishes one episode: verify media, write the feed once, commit generation 1",
  () =>
    story(
      Story.clock(dueAt),
      Story.provide(Operator, { authenticated: true }),
      Story.when(show, new Publish({ releaseId })),
      Story.rejected(new UnknownShow()),
      Story.when(show, new CreateShow({ settings })),
      expectEvents(show, new ShowCreated({ settings })),
      Story.when(show, new Publish({ releaseId })),
      Story.rejected(new NothingToPublish()),
      Story.when(show, new PutEpisode({ episode })),
      expectEvents(show, new EpisodePut({ episode })),
      Story.when(show, new Publish({ releaseId })),
      Story.call(ReleaseObjects.verifyMedia, { key: settings.coverKey }),
      Story.succeed(ReleaseObjects.verifyMedia, { size: 1 }),
      Story.call(ReleaseObjects.verifyMedia, {
        key: episode.audioKey,
        length: episode.length,
      }),
      Story.succeed(ReleaseObjects.verifyMedia, { size: 1 }),
      Story.call(ReleaseObjects.headFeed, { snapshot }),
      Story.succeed(ReleaseObjects.headFeed, { present: false }),
      Story.call(ReleaseObjects.putFeed, { snapshot }),
      Story.succeed(ReleaseObjects.putFeed, { written: true }),
      Story.call(ReleaseObjects.headFeed, { snapshot }),
      Story.succeed(ReleaseObjects.headFeed, { present: true }),
      expectEvents(
        show,
        accepted,
        new ReleaseCommitted({ releaseId, generation: 1 })
      ),
      ...announce(1),
      Story.state(show, { live: 1, manifest: snapshot }),
      Story.view(ShowStatus, show, { live: 1 }),
      Story.when(show, new Publish({ releaseId })),
      expectEvents(show)
    )
);

const failCover = [
  Story.call(ReleaseObjects.verifyMedia, { key: settings.coverKey }),
  Story.fail(
    ReleaseObjects.verifyMedia,
    new ObjectStoreUnavailable({ message: "injected" })
  ),
] as const;

it.effect("exhausts after bounded retries, then a redrive commits once", () =>
  story(
    Story.clock(dueAt),
    Story.given(
      show,
      new ShowCreated({ settings }),
      new EpisodePut({ episode })
    ),
    Story.provide(Operator, { authenticated: true }),
    Story.when(show, new Publish({ releaseId })),
    ...failCover,
    Story.advance("1 second"),
    ...failCover,
    Story.advance("2 seconds"),
    ...failCover,
    Story.advance("4 seconds"),
    ...failCover,
    expectEvents(
      show,
      accepted,
      new ReleaseExhausted({
        releaseId,
        round: 1,
        reason: "ObjectStoreUnavailable: injected",
      })
    ),
    Story.view(ShowStatus, show, { live: 0 }),
    Story.when(show, new Redrive({ releaseId })),
    Story.call(ReleaseObjects.verifyMedia, { key: settings.coverKey }),
    Story.succeed(ReleaseObjects.verifyMedia, { size: 1 }),
    Story.call(ReleaseObjects.verifyMedia, { key: episode.audioKey }),
    Story.succeed(ReleaseObjects.verifyMedia, { size: 1 }),
    Story.call(ReleaseObjects.headFeed, { snapshot }),
    Story.succeed(ReleaseObjects.headFeed, { present: true }),
    expectEvents(
      show,
      new ReleaseRedriven({ releaseId, round: 2 }),
      new ReleaseCommitted({ releaseId, generation: 1 })
    ),
    ...announce(1),
    Story.state(show, { live: 1 })
  )
);

it.effect(
  "a permanent failure exhausts the round at once, without retries",
  () =>
    story(
      Story.clock(dueAt),
      Story.given(
        show,
        new ShowCreated({ settings }),
        new EpisodePut({ episode })
      ),
      Story.provide(Operator, { authenticated: true }),
      Story.when(show, new Publish({ releaseId })),
      Story.call(ReleaseObjects.verifyMedia, { key: settings.coverKey }),
      Story.fail(
        ReleaseObjects.verifyMedia,
        new MediaUnverified({ key: settings.coverKey, message: "not uploaded" })
      ),
      expectEvents(
        show,
        accepted,
        new ReleaseExhausted({
          releaseId,
          round: 1,
          reason: "MediaUnverified: not uploaded",
        })
      )
    )
);

it.effect("replacing an episode does not count it twice", () =>
  story(
    Story.given(show, new ShowCreated({ settings })),
    Story.provide(Operator, { authenticated: true }),
    Story.when(show, new PutEpisode({ episode })),
    expectEvents(show, new EpisodePut({ episode })),
    Story.when(show, new PutEpisode({ episode: renamed })),
    expectEvents(show, new EpisodePut({ episode: renamed })),
    Story.view(ShowStatus, show, { episodes: 1 })
  )
);

const secondId = ReleaseId.make("r-2");

const later = DateTime.toEpochMillis(
  DateTime.makeUnsafe("2026-12-06T18:00:00Z")
);

const secondSnapshot = {
  slug,
  generation: 2,
  dueAt: later,
  show: settings,
  episodes: [{ ...episode, publishedAt: dueAt }],
};

const publishFeed = (snapshotOf: typeof snapshot) =>
  [
    Story.call(ReleaseObjects.verifyMedia, { key: settings.coverKey }),
    Story.succeed(ReleaseObjects.verifyMedia, { size: 1 }),
    Story.call(ReleaseObjects.verifyMedia, { key: episode.audioKey }),
    Story.succeed(ReleaseObjects.verifyMedia, { size: 1 }),
    Story.call(ReleaseObjects.headFeed, { snapshot: snapshotOf }),
    Story.succeed(ReleaseObjects.headFeed, { present: true }),
  ] as const;

it.effect(
  "an abandoned generation no longer blocks the show: the next release commits past the gap",
  () =>
    story(
      Story.clock(dueAt),
      Story.given(
        show,
        new ShowCreated({ settings }),
        new EpisodePut({ episode }),
        accepted,
        new ReleaseExhausted({
          releaseId,
          round: 1,
          reason: "MediaUnverified: gone",
        })
      ),
      Story.provide(Operator, { authenticated: true }),
      Story.clock(later),
      Story.when(show, new Publish({ releaseId: secondId })),
      expectEvents(
        show,
        new ReleaseAccepted({ releaseId: secondId, snapshot: secondSnapshot })
      ),
      Story.state(show, { live: 0 }),
      Story.when(show, new Abandon({ releaseId })),
      ...publishFeed(secondSnapshot),
      expectEvents(
        show,
        new ReleaseAbandoned({ releaseId, generation: 1 }),
        new ReleaseCommitted({ releaseId: secondId, generation: 2 })
      ),
      ...announce(2),
      Story.state(show, { live: 2, manifest: secondSnapshot }),
      Story.view(ShowStatus, show, { live: 2 }),
      Story.when(show, new Abandon({ releaseId: secondId })),
      Story.rejected(new NotAbandonable({ status: "committed" }))
    )
);

it.effect(
  "RestartRound opens a fresh round for a pending release once; a stale round is a no-op",
  () =>
    story(
      Story.clock(dueAt),
      Story.given(
        show,
        new ShowCreated({ settings }),
        new EpisodePut({ episode }),
        accepted
      ),
      Story.when(show, new RestartRound({ releaseId, round: 1 })),
      ...publishFeed(snapshot),
      expectEvents(
        show,
        new RoundRestarted({ releaseId, round: 2 }),
        new ReleaseCommitted({ releaseId, generation: 1 })
      ),
      ...announce(1),
      Story.when(show, new RestartRound({ releaseId, round: 1 })),
      expectEvents(show),
      Story.state(show, { live: 1 })
    )
);

const moved = {
  ...settings,
  title: "Tone Show, moved",
  publicBase: "https://pods.example.test",
};

it.effect("UpdateShow changes the settings the next release freezes", () =>
  story(
    Story.clock(dueAt),
    Story.provide(Operator, { authenticated: true }),
    Story.when(show, new UpdateShow({ settings: moved })),
    Story.rejected(new UnknownShow()),
    Story.given(
      show,
      new ShowCreated({ settings }),
      new EpisodePut({ episode })
    ),
    Story.when(show, new UpdateShow({ settings: moved })),
    expectEvents(show, new ShowUpdated({ settings: moved })),
    Story.when(show, new Publish({ releaseId })),
    ...publishFeed({ ...snapshot, show: moved }),
    expectEvents(
      show,
      new ReleaseAccepted({
        releaseId,
        snapshot: { ...snapshot, show: moved },
      }),
      new ReleaseCommitted({ releaseId, generation: 1 })
    ),
    ...announce(1, moved.publicBase),
    Story.state(show, { manifest: { ...snapshot, show: moved } })
  )
);
