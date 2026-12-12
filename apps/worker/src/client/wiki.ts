import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HtmlHydrate } from "effect/ui/html";

import { readerPage } from "../ReaderView.ts";
import { AttachPlayer } from "./Playback.ts";

const app = readerPage(AttachPlayer);

const state = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown)
);

const connectDocument = Effect.acquireRelease(
  Effect.sync(() => {
    const events = new AbortController();
    const { signal } = events;
    document.addEventListener(
      "play",
      (event) => {
        for (const player of document.querySelectorAll<HTMLMediaElement>(
          "audio,video"
        )) {
          if (player !== event.target && !player.paused) {
            player.pause();
          }
        }
      },
      { capture: true, signal }
    );
    document.addEventListener(
      "keydown",
      (event) => {
        const { target } = event;

        if (
          event.key !== "/" ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          !(target instanceof HTMLElement) ||
          target.isContentEditable ||
          target.closest("input,textarea,select")
        ) {
          return;
        }

        event.preventDefault();

        const input = document.querySelector<HTMLInputElement>(
          'input[type="search"]'
        );

        if (input) {
          input.focus();
        } else {
          location.assign("/search#q");
        }
      },
      { signal }
    );

    return events;
  }),
  (events) =>
    Effect.sync(() => {
      events.abort();
    })
);

const hydrate = Effect.gen(function* hydrate() {
  const container = document.querySelector<HTMLDivElement>("#reader");
  const payload = document.querySelector("#reader-state");

  if (!container || !payload) {
    return yield* Effect.void;
  }

  yield* connectDocument;

  const snapshot = yield* Schema.decodeEffect(state)(payload.textContent ?? "");
  const props = yield* HtmlHydrate.decodeProps(app, snapshot);

  const root = yield* HtmlHydrate.hydrateEffect(
    app,
    props,
    container,
    snapshot
  );

  yield* root.adopted;
  container.dataset.hydrated = "true";

  if (container.querySelector("media-controller")) {
    yield* Effect.tryPromise(() => import("./controls.ts")).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          for (const audio of container.querySelectorAll("audio")) {
            audio.controls = false;
          }

          container.dataset.controls = "ready";
        })
      ),
      Effect.catchTag("UnknownError", () =>
        Effect.sync(() => {
          for (const video of container.querySelectorAll("video")) {
            video.controls = true;
          }
        })
      )
    );
  }

  return yield* Effect.never;
});

Effect.runFork(hydrate.pipe(Effect.scoped, Effect.catchCause(Effect.logError)));
