import type { Entry, Page, Recording, Section } from "@ratcast/reader/Types";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import type { Mount } from "effect/ui";
import { Html } from "effect/ui/html";

import { audio, link, ordinaryClick, player, youtube } from "./PlaybackView.ts";
import type { View } from "./PlaybackView.ts";
import type { ReaderEvent, State, Props } from "./ReaderModel.ts";
import {
  initial,
  Message,
  ReaderModel,
  ReaderProps,
  update,
} from "./ReaderModel.ts";

type PlaybackMount = Mount.Factory<State["request"], ReaderEvent>;

const pad = (v: number) => String(v).padStart(2, "0");

export const clock = (time: number) => {
  const seconds = Math.floor(time);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const mm = hours === 0 ? String(minutes) : `${hours}:${pad(minutes)}`;

  return `${mm}:${pad(seconds % 60)}`;
};

const dateLabel = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: "UTC",
});

const date = (time: number) => Option.getOrUndefined(DateTime.make(time));

export const iso = (time: number) => {
  const value = date(time);

  return value === undefined ? "" : DateTime.formatIso(value);
};

export const navItems = [
  ["/", "Episodes"],
  ["/guests", "Guests"],
  ["/interests", "Interests"],
  ["/references", "References"],
  ["/search", "Search"],
] as const;

const githubPath =
  "M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82A7.65 7.65 0 018 3.86a7.65 7.65 0 012 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8Z";

const meta = (h: View, record: Recording) => {
  const when = date(record.publishedAt);

  return h.p
    .class("meta")
    .children(
      when &&
        h.time
          .attr("datetime", DateTime.formatIso(when))
          .children(DateTime.formatIntl(when, dateLabel)),
      when && " · ",
      clock(record.duration)
    );
};

const header = (h: View, props: Props) => {
  const { page, title } = props;
  const home = page.kind === "show";
  const intro = page.description;
  const end = intro.indexOf(". ");
  const about = intro.length >= 300 && end !== -1;

  return h.header.attr("class", home ? undefined : "compact").children(
    h.a.attrs({ href: "/", "aria-label": "Home" }).children(
      h.img.attrs({
        src: props.cover,
        fetchpriority: home ? undefined : "low",
        width: "108",
        height: "108",
        alt: "",
      })
    ),
    h.div.children(
      h.div
        .class("byline")
        .children(
          home
            ? h.h1(title)
            : h.a.attrs({ class: "brand", href: "/" }).children(title),
          h.span.class("meta").children(`with ${props.author}`)
        ),
      home &&
        (about
          ? h.p(intro.slice(0, end + 1))
          : h.p.class("notes").children(intro)),
      home &&
        about &&
        h.details(
          h.summary("About the show"),
          h.p.class("notes").children(intro.slice(end + 2))
        )
    )
  );
};

const navigation = (h: View, page: Page) => {
  const current = new URL(page.url).pathname;

  return h.nav.attr("aria-label", "Browse").children(
    navItems.map(([path, label]) => {
      const selected =
        current === path ||
        current.startsWith(`${path}/`) ||
        (path === "/" && current.startsWith("/episodes/"));

      return h.a
        .key(path)
        .attrs({
          href: path,
          "aria-current": selected ? "page" : undefined,
          "aria-keyshortcuts": path === "/search" ? "/" : undefined,
        })
        .children(label);
    })
  );
};

const row = (
  h: View,
  section: Section,
  entry: Entry,
  page: Page,
  active: boolean
) => {
  const { start, title, url } = entry;

  const detail =
    entry.text === undefined
      ? undefined
      : h.span.class("meta").children(` · ${entry.text}`);

  const item = h.li.key(`${url}|${title}`);

  if (start === undefined) {
    return item.children(link(h, url, title), detail);
  }

  const at = clock(start);

  const time = h.a
    .attrs({
      class: "stamp",
      href: url,
      "data-seek": entry.episodeId ?? "",
      "data-at": String(start),
      "aria-label": `Play at ${at}`,
    })
    .on(
      "click",
      (event) =>
        ordinaryClick(event) &&
        entry.episodeId !== undefined &&
        page.recordings[0]?.id === entry.episodeId &&
        page.kind !== "show"
          ? Message.ClickedTime({ seconds: start })
          : undefined,
      { preventDefault: true }
    )
    .children(at);

  if (section.title === "Highlights") {
    return item.children(h.blockquote(h.p(`“${title}”`), time, detail));
  }

  return item
    .attrs({
      class: active ? "timed active" : "timed",
      "data-start": String(start),
    })
    .children(time, h.span(title, detail));
};

const sectionView = (h: View, section: Section, page: Page, time: number) => {
  if (section.entries.length === 0) {
    return false;
  }

  const passages = section.title === "Passages";
  const list = passages || section.title === "Chapters" ? h.ol : h.ul;

  const title =
    page.kind === "episode" && section.title === "Transcript"
      ? "Read along"
      : section.title;

  const active = section.entries.findLast(
    (entry) => entry.start !== undefined && entry.start <= time
  );

  return h.section
    .key(section.title)
    .children(
      title !== page.title && h.h2(title),
      list
        .attr("class", passages ? "passages" : undefined)
        .children(
          section.entries.map((entry) =>
            row(h, section, entry, page, entry === active)
          )
        )
    );
};

const compact = (
  h: View,
  record: Recording,
  entry: Entry | undefined,
  guests: readonly Entry[],
  eager: boolean
) => {
  const path = `/episodes/${record.id}`;

  const byline = guests.length
    ? guests.flatMap((guest, i) => [
        i ? ", " : "",
        link(h, guest.url, guest.title),
      ])
    : entry?.text;

  return h.article
    .key(record.id)
    .attr("id", record.id)
    .children(
      h.h3(
        h.a.attr("href", path).children(
          record.thumbnail !== undefined &&
            h.img.attrs({
              src: record.thumbnail,
              width: "88",
              height: "88",
              alt: "",
              loading: eager ? undefined : "lazy",
              decoding: "async",
            }),
          record.title
        )
      ),
      h.div
        .class("byline")
        .children(
          byline !== undefined &&
            byline !== "" &&
            h.span.class("meta").children(byline),
          meta(h, record)
        ),
      record.watch &&
        h.a
          .attrs({
            class: "watch",
            href: path,
            "aria-label": `Watch ${record.title}`,
          })
          .children("Watch"),
      h.details(
        h.summary("Listen"),
        audio(h, record),
        h.div
          .class("links")
          .children(
            link(h, path, "Episode page"),
            record.video !== undefined &&
              link(
                h,
                record.video,
                youtube(record.video) ? "YouTube" : "Watch video"
              )
          )
      )
    );
};

const search = (h: View, page: Page) =>
  h.form.attrs({ action: "/search", role: "search", method: "get" }).children(
    h.input.attrs({
      id: "q",
      name: "q",
      type: "search",
      "aria-label": "Search episodes and transcripts",
      placeholder: "Search episodes and transcripts",
      value: new URL(page.url).searchParams.get("q") ?? "",
    }),
    h.button.attr("type", "submit").children("Search")
  );

const main = (
  h: View,
  props: Props,
  model: State,
  attach?: PlaybackMount,
  frame?: string
) => {
  const { page, featured } = props;
  const root = h.main.attrs({ id: "reader-main", tabindex: "-1" });

  if (page.kind === "show") {
    const episodes = page.sections.find((s) => s.title === "Episodes");
    const entries = new Map(episodes?.entries.map((e) => [e.episodeId, e]));

    return root.children(
      page.sections.map((s) =>
        s === episodes ? undefined : sectionView(h, s, page, -1)
      ),
      featured &&
        h.p.class("question").children(link(h, featured.url, featured.title)),
      h.section(
        h.h2("Episodes"),
        page.recordings.map((r, index) =>
          compact(h, r, entries.get(r.id), props.guests[r.id] ?? [], index < 2)
        )
      )
    );
  }

  const [current] = page.recordings;
  const area = attach && current ? root.onMount(attach(model.request)) : root;

  return area.children(
    h.h1(page.title),
    current && meta(h, current),
    page.kind === "search" && search(h, page),
    current && player(h, current, page, props.language, model, frame),
    page.description && h.p.class("notes").children(page.description),
    page.sections.map((s) => sectionView(h, s, page, model.position))
  );
};

const footer = (h: View, props: Props) =>
  h.footer.children(
    link(h, props.rss, "RSS feed"),
    props.listen.map((item) =>
      h.a.key(item.url).attr("href", item.url).children(item.label)
    ),
    link(h, props.md, "Markdown"),
    link(h, props.json, "JSON"),
    link(h, "/llms.txt", "Agent guide"),
    props.sourceRepo !== undefined &&
      h.a
        .attrs({
          class: "source",
          href: props.sourceRepo,
          "aria-label": "Host your own podcast · Source on GitHub",
        })
        .children(
          h.svg
            .attrs({
              "aria-hidden": "true",
              width: "16",
              height: "16",
              viewBox: "0 0 16 16",
              fill: "currentColor",
            })
            .children(h.path.attr("d", githubPath)),
          " Host your own"
        )
  );

export const readerPage = (attach?: PlaybackMount, frame?: string) =>
  Html.component({
    name: "RatcastReader",
    props: ReaderProps,
    model: ReaderModel,
    message: Message,
  }).make({
    init: ($) => initial($.props.page),
    update: ($, message) => update($.model, message),
    view: (h, model) =>
      h.div
        .class("wiki")
        .children(
          h.a
            .attrs({ class: "skip", href: "#reader-main" })
            .children("Skip to content"),
          header(h, h.props),
          navigation(h, h.props.page),
          main(h, h.props, model, attach, frame),
          footer(h, h.props)
        ),
  });
