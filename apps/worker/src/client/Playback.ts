import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { Mount } from "effect/ui";
import type Hls from "hls.js";

import type { ReaderEvent } from "../ReaderModel.ts";
import { Intent, Message, Request } from "../ReaderModel.ts";
import { pairCaptions } from "./Captions.ts";

const playback = (root: HTMLElement, emit: (message: ReaderEvent) => void) => {
  const audio = root.querySelector("audio");
  const video = root.querySelector("video");
  const player = root.querySelector<HTMLElement>(".player");
  const play = root.querySelector<HTMLAnchorElement>(".play");

  if (!audio || !player) {
    return null;
  }

  const events = new AbortController();
  const options = { signal: events.signal };
  const duration = Number(player.dataset.duration);
  const start = Number(new URLSearchParams(location.search).get("t"));

  const valid = (time: number) =>
    Number.isFinite(time) && time >= 0 && time < duration;

  let position = valid(start) ? start : 0;
  let media: HTMLMediaElement = video ?? audio;
  let hls: Hls | undefined;
  let ready = false;
  let loading = false;
  let previous = -1;

  const sync = (time: number) => {
    if (!valid(time)) {
      return;
    }

    position = time;

    if (Math.floor(time) === previous) {
      return;
    }

    previous = Math.floor(time);
    emit(Message.ChangedPosition({ position: time }));
  };

  const surface = (notice = "") => {
    const videoSurface = ready ? "Video" : "Poster";
    emit(
      Message.ChangedSurface({
        surface: media === audio ? "Audio" : videoSurface,
        notice,
      })
    );
  };

  const select = (next: HTMLMediaElement) => {
    const old = media;
    old.pause();
    media = next;
    next.playbackRate = old.playbackRate;
    next.volume = old.volume;
    next.muted = old.muted;
    surface();
  };

  const failed = () => {
    if (media === audio) {
      surface("Playback failed. Try the audio download.");

      return;
    }

    ready = false;
    select(audio);
    audio.currentTime = position;
    hls?.destroy();
    hls = undefined;
    surface("Video unavailable. Press play for audio or try the video again.");
  };

  const resume = () => {
    const target = media;
    Effect.runFork(
      Effect.tryPromise(() => target.play()).pipe(
        Effect.catchTag("UnknownError", () =>
          Effect.sync(() => {
            if (media === target && target.paused && !target.error) {
              surface("Press play to continue.");
            }
          })
        )
      ),
      options
    );
  };

  const begin = () => {
    if (!video || !play || loading) {
      return;
    }

    loading = true;
    surface("Loading video…");
    const native = video.canPlayType("application/vnd.apple.mpegurl");

    const useLibrary =
      !native ||
      window.MediaSource?.isTypeSupported('video/mp4; codecs="avc1.42E01E"');

    const attach = (library?: typeof Hls) => {
      loading = false;

      if (options.signal.aborted || media !== video) {
        return;
      }

      if (library && library.isSupported()) {
        const separate =
          new URL(play.href).hostname === "stream.mux.com" &&
          !!video.querySelector("track");

        hls = new library({
          startPosition: position,
          renderTextTracksNatively: !separate,
        });
        hls.on(library.Events.ERROR, (_, error) => {
          if (error.fatal && media === video) {
            failed();
          }
        });
        hls.loadSource(play.href);
        hls.attachMedia(video);
      } else if (!native) {
        failed();

        return;
      } else if (video.error) {
        video.load();
      }

      ready = true;
      surface();

      if (document.activeElement === play) {
        player
          .querySelector<HTMLElement>("media-play-button")
          ?.focus({ preventScroll: true });
      }

      resume();
    };

    if (useLibrary) {
      Effect.runFork(
        Effect.tryPromise(() => import("hls.js")).pipe(
          Effect.match({
            onSuccess: (module) => {
              attach(module.default);
            },
            onFailure: () => {
              attach();
            },
          }),
          Effect.catchDefect(() => Effect.sync(failed))
        ),
        options
      );
    } else {
      attach();
    }
  };

  const seek = (time: number, autoplay: boolean) => {
    if (!valid(time)) {
      return;
    }

    previous = -1;
    sync(time);

    if (media === video && !ready) {
      if (autoplay) {
        begin();
      }

      return;
    }

    media.currentTime = time;

    if (autoplay) {
      resume();
    }
  };

  video?.addEventListener(
    "loadedmetadata",
    () => {
      if (media === video) {
        video.currentTime = position;
      }
    },
    options
  );

  const listen = (target: HTMLMediaElement) => {
    target.addEventListener(
      "timeupdate",
      () => {
        if (target === media && target.readyState && !target.seeking) {
          sync(target.currentTime);
        }
      },
      options
    );
    target.addEventListener(
      "play",
      () => {
        if (target === media) {
          surface();
        }
      },
      options
    );
    target.addEventListener(
      "error",
      () => {
        if (target === media && (target === audio || ready)) {
          failed();
        }
      },
      options
    );
  };

  listen(audio);

  if (video) {
    listen(video);
    const subtitles = video.querySelector("track");
    subtitles?.addEventListener(
      "load",
      () => {
        const { track } = subtitles;
        const cues = [...(track.cues ?? [])];

        if (
          typeof VTTCue !== "undefined" &&
          cues.every((cue) => cue instanceof VTTCue)
        ) {
          for (const [first, second] of pairCaptions(cues)) {
            track.removeCue(second);
            first.text += `\n${second.text}`;
            first.endTime = second.endTime;
          }
        }
      },
      options
    );
  }

  surface();

  if (start > 0) {
    seek(position, false);
    const passages = root.querySelectorAll<HTMLElement>(".passages .timed");
    [...passages]
      .findLast((row) => Number(row.dataset.start) <= position)
      ?.scrollIntoView({ block: "center" });
  }

  return {
    close: () => {
      events.abort();
      hls?.destroy();
    },
    run: ({ intent }: typeof Request.Type) => {
      Intent.match(intent, {
        Idle: () => {
          surface();
        },
        Start: begin,
        Switch: () => {
          if (!video) {
            return;
          }

          const playing = !media.paused;
          const time = media.readyState ? media.currentTime : position;
          select(media === audio ? video : audio);
          seek(time, playing);
        },
        Seek: ({ seconds }) => {
          seek(seconds, true);
          const url = new URL(location.href);
          url.searchParams.set("t", String(seconds));
          history.replaceState(null, "", url);

          if (media === video && player.getBoundingClientRect().top < 0) {
            player.scrollIntoView({ block: "start" });
          }
        },
      });
    },
  };
};

export const AttachPlayer = Mount.makeStream(
  "RatcastPlayback",
  { args: Request },
  (root, _args, changes) =>
    Stream.callback<ReaderEvent>((queue) =>
      Effect.gen(function* connect() {
        if (!(root instanceof HTMLElement)) {
          return;
        }

        const adapter = yield* Effect.acquireRelease(
          Effect.sync(() =>
            playback(root, (message) => {
              Queue.offerUnsafe(queue, message);
            })
          ),
          (instance) => Effect.sync(() => instance?.close())
        );

        if (adapter) {
          yield* Stream.runForEach(changes, (request) =>
            Effect.sync(() => {
              adapter.run(request);
            })
          ).pipe(Effect.forkScoped);
        }
      })
    )
);
