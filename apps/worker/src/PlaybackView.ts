import type { Page, Recording } from "@ratcast/reader/Types";
import { Html } from "effect/ui/html";

import { Message } from "./ReaderModel.ts";
import type { State, ReaderEvent } from "./ReaderModel.ts";

export type View = Html.H<ReaderEvent>;

const Controller = Html.customElement({ tag: "media-controller" });

const Bar = Html.customElement({ tag: "media-control-bar" });

const Play = Html.customElement({ tag: "media-play-button" });

const Back = Html.customElement({ tag: "media-seek-backward-button" });

const Ahead = Html.customElement({ tag: "media-seek-forward-button" });

const Time = Html.customElement({ tag: "media-time-display" });

const Scrubber = Html.customElement({ tag: "media-time-range" });

const Volume = Html.customElement({ tag: "media-volume-range" });

const Mute = Html.customElement({ tag: "media-mute-button" });

const Speed = Html.customElement({ tag: "media-playback-rate-button" });

const Captions = Html.customElement({ tag: "media-captions-button" });

const Pip = Html.customElement({ tag: "media-pip-button" });

const Full = Html.customElement({ tag: "media-fullscreen-button" });

const Loading = Html.customElement({ tag: "media-loading-indicator" });

export const ordinaryClick = (event: Html.PointerPayload) =>
  event.button === 0 &&
  !event.alt &&
  !event.ctrl &&
  !event.meta &&
  !event.shift;

export const youtube = (value: string) =>
  ["youtube.com", "www.youtube.com", "youtu.be", "m.youtube.com"].includes(
    URL.parse(value)?.hostname ?? ""
  );

export const link = (h: View, href: string, label: string) =>
  h.a.attr("href", href).children(label);

const controls = (h: View, video: boolean) =>
  Bar(h).children(
    Play(h),
    Back(h).attr("seekoffset", "10"),
    Ahead(h).attr("seekoffset", "10"),
    Time(h).attr("showduration", ""),
    Scrubber(h),
    Mute(h),
    Volume(h),
    Speed(h),
    video && Captions(h),
    video && Pip(h),
    video && Full(h)
  );

export const audio = (h: View, record: Recording, hidden = false) =>
  Controller(h)
    .attrs({
      audio: "",
      defaultduration: String(record.duration),
      hidden: hidden ? "" : undefined,
    })
    .children(
      h.audio
        .attrs({
          controls: "",
          preload: "none",
          "aria-label": record.title,
          src: record.audio,
          slot: "media",
        })
        .children(link(h, record.audio, "Download audio")),
      controls(h, false)
    );

const screen = (
  h: View,
  record: Recording,
  language: string,
  model: State,
  frame?: string
) => {
  const { watch } = record;

  if (!watch) {
    return false;
  }

  const playing = model.surface === "Video";

  return h.div
    .attrs({
      class: "screen",
      hidden: model.surface === "Audio" ? "" : undefined,
    })
    .children(
      h.img.attrs({
        class: "preview",
        alt: "",
        hidden: playing ? "" : undefined,
        src: frame ?? watch.preview ?? watch.poster,
        fetchpriority: "high",
        decoding: "sync",
      }),
      Controller(h)
        .attrs({
          class: playing ? "started" : "poster",
          defaultduration: String(record.duration),
        })
        .children(
          h.video
            .attrs({
              playsinline: "",
              preload: "none",
              crossorigin: "anonymous",
              poster:
                frame === undefined
                  ? (watch.preview ?? watch.poster)
                  : undefined,
              "aria-label": record.title,
              slot: "media",
              tabindex: "-1",
            })
            .children(
              h.source.attrs({
                src: watch.playback,
                type: "application/vnd.apple.mpegurl",
              }),
              watch.captions !== undefined &&
                h.track.attrs({
                  kind: "captions",
                  src: watch.captions,
                  srclang: language,
                  label: language === "en" ? "English" : language,
                })
            ),
          Loading(h).attr("slot", "centered-chrome"),
          controls(h, true)
        ),
      h.p.attrs({ class: "meta", role: "status" }).children(model.notice),
      h.a
        .attrs({
          class: "play",
          hidden: playing ? "" : undefined,
          href: watch.playback,
          "aria-label":
            model.position > 0
              ? `Play video from ${model.position} seconds`
              : "Play video",
        })
        .on(
          "click",
          (event) => (ordinaryClick(event) ? Message.ClickedPlay() : undefined),
          { preventDefault: true }
        )
        .children(
          h.svg
            .attrs({
              width: "32",
              height: "32",
              viewBox: "0 0 32 32",
              "aria-hidden": "true",
            })
            .children(
              h.path.attrs({ fill: "currentColor", d: "M7 3v26l21-13z" })
            )
        )
    );
};

const positioned = (
  h: View,
  href: string,
  label: string,
  target: "reader" | "youtube",
  position: number
) => {
  if (target === "reader") {
    const to =
      position >= 0 ? `${href}?t=${String(Math.floor(position))}` : href;

    return h.a.attrs({ "data-position": target, href: to }).children(label);
  }

  const url = new URL(href);

  if (position >= 0) {
    url.searchParams.set("t", `${String(Math.floor(position))}s`);
  }

  return h.a.attrs({ "data-position": target, href: url.href }).children(label);
};

export const player = (
  h: View,
  record: Recording,
  page: Page,
  language: string,
  model: State,
  frame?: string
) => {
  const path = `/episodes/${record.id}`;
  const transcript = page.kind === "transcript";
  const hosted = page.kind === "episode" && record.watch !== undefined;

  const related =
    transcript ||
    page.sections.some(
      (s) =>
        s.title === "Transcript" &&
        s.entries.some((e) => e.url.endsWith(`${path}/transcript`))
    );

  const episodeLabel = record.watch ? "Watch episode" : "Episode";

  const subtitles = transcript
    ? []
    : record.transcripts.filter(
        ({ title, url }) => title.endsWith(" · SRT") || url.endsWith(".srt")
      );

  const external =
    record.video !== undefined &&
    (youtube(record.video)
      ? positioned(h, record.video, "YouTube", "youtube", model.position)
      : link(h, record.video, "Watch video"));

  return h.div
    .attrs({
      class: "player",
      "data-episode": record.id,
      "data-duration": String(record.duration),
    })
    .children(
      hosted && screen(h, record, language, model, frame),
      audio(h, record, hosted && model.surface !== "Audio"),
      h.div.class("links").children(
        hosted &&
          h.button
            .attrs({
              type: "button",
              class: "mode",
            })
            .on("click", Message.ClickedMode())
            .children(model.surface === "Audio" ? "Watch video" : "Audio only"),
        external,
        related &&
          positioned(
            h,
            transcript ? path : `${path}/transcript`,
            transcript ? episodeLabel : "Transcript",
            "reader",
            model.position
          ),
        link(h, record.audio, "Download audio"),
        subtitles.map(({ url, title }) =>
          h.a
            .key(url)
            .attrs({ href: url, download: `${record.id}.srt` })
            .children(subtitles.length === 1 ? "Download SRT" : title)
        )
      ),
      (!hosted || model.surface === "Audio") &&
        h.p.attrs({ class: "meta", role: "status" }).children(model.notice)
    );
};
