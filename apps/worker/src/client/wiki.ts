import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HtmlHydrate } from "effect/ui/html";

import { readerPage } from "../ReaderView.ts";
import { AttachPlayer } from "./Playback.ts";

const app = readerPage(
  AttachPlayer,
  document.querySelector<HTMLImageElement>(
    '.screen img.preview[src^="data:image/webp;base64,"]'
  )?.src
);

const state = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown)
);

const hydrate = Effect.gen(function* hydrate() {
  const container = document.querySelector<HTMLDivElement>("#reader");
  const payload = document.querySelector("#reader-state");

  if (!container || !payload) {
    return yield* Effect.void;
  }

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
  container.dispatchEvent(new Event("playerready"));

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
