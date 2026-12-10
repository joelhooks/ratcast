import { it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Predicate from "effect/Predicate";
import { expect } from "vitest";

import { GrantId } from "../src/Grant/Grant.values.ts";
import { Operator } from "../src/Operator.context.ts";
import { Abandon } from "../src/Podcast/Abandon.command.ts";
import { AgentEditsReviewed } from "../src/Podcast/AgentReview.ts";
import { Commit } from "../src/Podcast/Commit.command.ts";
import {
  AgentEdit,
  AgentPrepare,
  AgentPut,
} from "../src/Podcast/Editorial.commands.ts";
import { EpisodeIdentityConflict } from "../src/Podcast/EpisodeIdentityConflict.rejection.ts";
import { FuturePublicationDate } from "../src/Podcast/FuturePublicationDate.rejection.ts";
import { freeze } from "../src/Podcast/Planning.ts";
import { Podcast } from "../src/Podcast/Podcast.aggregate.ts";
import { emptyPodcast } from "../src/Podcast/PodcastState.ts";
import { Publish } from "../src/Podcast/Publish.command.ts";
import { PutEpisode } from "../src/Podcast/PutEpisode.command.ts";
import { evolveReview } from "../src/Podcast/ReviewDecisions.ts";
import { UpdateShow } from "../src/Podcast/UpdateShow.command.ts";
import { MediaKey, EpisodeId, ReleaseId } from "../src/Podcast/Values.ts";
import { episode, settings, slug } from "./fixtures.ts";

const baseline = { ...emptyPodcast, settings, episodes: [episode] };

const options = {
  id: slug,
  now: DateTime.makeUnsafe("2026-12-06T17:00:00Z"),
  context: Context.make(Operator, { authenticated: true }),
};

const id = EpisodeId.make("other");

it("refuses duplicate GUIDs and cross-episode or cover keys in every media field", () => {
  const key = MediaKey.make("other.mp3");
  const distinct = { ...episode, id, guid: "other-guid", audioKey: key };

  const cases = [
    { ...distinct, guid: episode.guid },
    { ...distinct, audioKey: episode.audioKey },
    { ...distinct, audioKey: settings.coverKey },
    { ...distinct, chaptersKey: episode.audioKey },
    { ...distinct, chaptersKey: settings.coverKey },
    {
      ...distinct,
      transcripts: [
        { key: episode.audioKey, type: "text/vtt", language: "en" },
      ],
    },
    {
      ...distinct,
      transcripts: [
        { key: settings.coverKey, type: "text/vtt", language: "en" },
      ],
    },
  ] as const;

  for (const candidate of cases) {
    const result = Podcast.predict(
      baseline,
      new PutEpisode({ episode: candidate }),
      options
    );

    expect(Predicate.isTagged("Rejected")(result) && result.rejection).toEqual(
      new EpisodeIdentityConflict()
    );
  }

  expect(
    Podcast.predict(
      baseline,
      new PutEpisode({
        episode: { ...episode, guid: "new-draft-guid", audioKey: key },
      }),
      options
    )._tag
  ).toBe("Accepted");
  expect(
    Podcast.predict(
      { ...baseline, withdrawn: [episode.id] },
      new PutEpisode({ episode }),
      options
    )._tag
  ).toBe("Rejected");
});

it("bounds operator dates, ignores agent dates and keeps an approved date on discard", () => {
  const publishedAt = Date.UTC(2026, 11, 5);
  const future = { ...episode, publishedAt: Date.UTC(2026, 11, 7) };
  const initial = { ...baseline, episodes: [{ ...episode, publishedAt }] };

  const refused = Podcast.predict(
    initial,
    new PutEpisode({ episode: future }),
    options
  );

  expect(Predicate.isTagged("Rejected")(refused) && refused.rejection).toEqual(
    new FuturePublicationDate()
  );

  const receipt = {
    grantId: GrantId.make("1".repeat(32)),
    key: "test:put",
    fingerprint: "newer",
  };

  const edited = Podcast.predict(
    initial,
    new AgentEdit({ action: AgentPut.make({ episode: future }), receipt }),
    options
  );

  if (!Predicate.isTagged("Accepted")(edited)) {
    throw new Error("Grant edit refused");
  }

  expect(edited.state.episodes[0]?.publishedAt).toBe(publishedAt);

  const releaseId = ReleaseId.make("imported");

  const snapshot = freeze(initial, slug, DateTime.toEpochMillis(options.now));

  const reviewed = evolveReview(
    { ...edited.state, preparations: [{ releaseId, base: 0, snapshot }] },
    new AgentEditsReviewed({
      releaseId,
      mode: "prepared",
      versions: [{ episodeId: episode.id, fingerprint: "older" }],
    })
  );

  expect(reviewed.unreviewed?.[0]?.previous?.publishedAt).toBe(publishedAt);
});

it("only explicit stuck-pending abandonment lets a later generation pass the gap", () => {
  const firstId = ReleaseId.make("first");

  const first = Podcast.predict(
    baseline,
    new Publish({ releaseId: firstId }),
    options
  );

  if (!Predicate.isTagged("Accepted")(first)) {
    throw new Error("first publish was not accepted");
  }

  expect(
    Podcast.predict(first.state, new Abandon({ releaseId: firstId }), options)
      ._tag
  ).toBe("Rejected");
  expect(
    Podcast.predict(
      first.state,
      new UpdateShow({
        settings: { ...settings, publicBase: "https://other.example.test" },
      }),
      options
    )._tag
  ).toBe("Rejected");

  const abandoned = Podcast.predict(
    first.state,
    new Abandon({ releaseId: firstId, stuckPending: true }),
    options
  );

  if (!Predicate.isTagged("Accepted")(abandoned)) {
    throw new Error("explicit abandonment was not accepted");
  }

  expect(
    Podcast.predict(
      abandoned.state,
      new Commit({ releaseId: firstId, generation: 1 }),
      options
    )._tag
  ).toBe("Rejected");
  const nextId = ReleaseId.make("next");

  const next = Podcast.predict(
    abandoned.state,
    new Publish({ releaseId: nextId }),
    options
  );

  if (!Predicate.isTagged("Accepted")(next)) {
    throw new Error("next release was not accepted");
  }

  expect(
    Podcast.predict(
      next.state,
      new Commit({ releaseId: nextId, generation: 2 }),
      options
    )._tag
  ).toBe("Accepted");
});

it("bounds receipt state while retaining the newest receipts", () => {
  const receipts = Array.from({ length: 256 }, (_, i) => ({
    grantId: GrantId.make("0".repeat(32)),
    key: `older:${i}`,
    fingerprint: "fingerprint",
  }));

  const newest = {
    grantId: GrantId.make("0".repeat(32)),
    key: "newest",
    fingerprint: "fingerprint",
  };

  const result = Podcast.predict(
    { ...baseline, agentReceipts: receipts },
    new AgentEdit({
      action: AgentPrepare.make({ releaseId: ReleaseId.make("test") }),
      receipt: newest,
    }),
    options
  );

  expect(result._tag).toBe("Accepted");

  if (Predicate.isTagged("Accepted")(result)) {
    expect(result.state.agentReceipts).toEqual([...receipts.slice(1), newest]);
  }
});
