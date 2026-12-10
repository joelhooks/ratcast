import { it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { expect } from "vitest";

import { Operator } from "../src/Operator.context.ts";
import { Abandon } from "../src/Podcast/Abandon.command.ts";
import { Commit } from "../src/Podcast/Commit.command.ts";
import { MarkExhausted } from "../src/Podcast/MarkExhausted.command.ts";
import { Podcast } from "../src/Podcast/Podcast.aggregate.ts";
import { emptyPodcast } from "../src/Podcast/PodcastState.ts";
import type { PodcastState } from "../src/Podcast/PodcastState.ts";
import { Publish } from "../src/Podcast/Publish.command.ts";
import { Redrive } from "../src/Podcast/Redrive.command.ts";
import { ReleaseId } from "../src/Podcast/Values.ts";
import { episode, settings, slug } from "./fixtures.ts";

const Step = Schema.Struct({
  op: Schema.Literals(["publish", "commit", "exhaust", "redrive", "abandon"]),
  target: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })),
  skew: Schema.Int.check(Schema.isBetween({ minimum: -1, maximum: 1 })),
});

const history = Schema.Array(Step).check(Schema.isMaxLength(40));

type State = typeof PodcastState.Type;

type Status = "pending" | "exhausted" | "committed" | "abandoned";

interface World {
  state: State;
  readonly model: Status[];
  live: number;
}

const operator = Context.make(Operator, { authenticated: true });

const now = DateTime.makeUnsafe("2026-12-06T17:00:00Z");

const isAccepted = Predicate.isTagged("Accepted");

const options = { id: slug, now };

const publish = (world: World, releaseId: typeof ReleaseId.Type) => {
  const outcome = Podcast.predict(world.state, new Publish({ releaseId }), {
    ...options,
    context: operator,
  });

  expect(isAccepted(outcome)).toBe(true);

  if (isAccepted(outcome)) {
    world.state = outcome.state;

    while (world.model.length < world.state.releases.length) {
      world.model.push("pending");
    }
  }
};

const commit = (
  world: World,
  releaseId: typeof ReleaseId.Type,
  generation: number
) => {
  const outcome = Podcast.predict(
    world.state,
    new Commit({ releaseId, generation }),
    options
  );

  const index = world.state.releases.findIndex(
    (row) => row.releaseId === releaseId
  );

  const skipped = world.model.slice(world.live, Math.max(world.live, index));

  const allowed =
    world.model[index] === "pending" &&
    index + 1 === generation &&
    generation > world.live &&
    skipped.every((status) => status === "abandoned");

  expect(isAccepted(outcome)).toBe(allowed);

  if (isAccepted(outcome)) {
    world.state = outcome.state;
    world.model[index] = "committed";
    world.live = generation;
  }
};

const exhaust = (world: World, releaseId: typeof ReleaseId.Type) => {
  const index = world.state.releases.findIndex(
    (row) => row.releaseId === releaseId
  );

  const round = world.state.releases[index]?.round ?? 1;

  const outcome = Podcast.predict(
    world.state,
    new MarkExhausted({ releaseId, round, reason: "generated" }),
    options
  );

  if (isAccepted(outcome)) {
    world.state = outcome.state;

    if (world.model[index] === "pending") {
      world.model[index] = "exhausted";
    }
  }
};

const redrive = (world: World, releaseId: typeof ReleaseId.Type) => {
  const index = world.state.releases.findIndex(
    (row) => row.releaseId === releaseId
  );

  const outcome = Podcast.predict(world.state, new Redrive({ releaseId }), {
    ...options,
    context: operator,
  });

  expect(isAccepted(outcome)).toBe(world.model[index] === "exhausted");

  if (isAccepted(outcome)) {
    world.state = outcome.state;
    world.model[index] = "pending";
  }
};

const abandon = (world: World, releaseId: typeof ReleaseId.Type) => {
  const index = world.state.releases.findIndex(
    (row) => row.releaseId === releaseId
  );

  const outcome = Podcast.predict(world.state, new Abandon({ releaseId }), {
    ...options,
    context: operator,
  });

  const status = world.model[index];

  expect(isAccepted(outcome)).toBe(
    status === "exhausted" || status === "abandoned"
  );

  if (isAccepted(outcome)) {
    world.state = outcome.state;
    world.model[index] = "abandoned";
  }
};

it.prop(
  "the live generation only moves forward, to the next release that is not abandoned",
  { steps: Arbitrary.schema(history) },
  ({ steps }) => {
    const world: World = {
      state: { ...emptyPodcast, settings, episodes: [episode] },
      model: [],
      live: 0,
    };

    for (const { op, target, skew } of steps) {
      const releaseId = ReleaseId.make(`r-${target}`);

      const known = world.state.releases.find(
        (row) => row.releaseId === releaseId
      );

      if (op === "publish") {
        publish(world, releaseId);
      } else if (known !== undefined && op === "commit") {
        commit(world, releaseId, known.generation + skew);
      } else if (known !== undefined && op === "exhaust") {
        exhaust(world, releaseId);
      } else if (known !== undefined && op === "abandon") {
        abandon(world, releaseId);
      } else if (known !== undefined) {
        redrive(world, releaseId);
      }

      expect(world.state.live).toBe(world.live);
    }

    expect(world.state.live).toBe(world.model.lastIndexOf("committed") + 1);
    expect(
      world.model
        .slice(0, world.live)
        .every((status) => status === "committed" || status === "abandoned")
    ).toBe(true);
  },
  { arbitrary: { runs: 1000 } }
);
