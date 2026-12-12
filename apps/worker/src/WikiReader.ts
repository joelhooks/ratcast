import type {
  Entry,
  Library,
  Page,
  Recording,
  Section,
} from "@ratcast/reader/Types";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import { feedContentType } from "./Keys.ts";
import type { ShowPageConfig } from "./ShowPageConfig.ts";
import { wikiStyle } from "./WikiStyle.ts";

export { readerScript } from "./WikiClient.ts";

interface PublicTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
}

const escape = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const pad = (v: number) => String(v).padStart(2, "0");

const clock = (time: number) => {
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

const iso = (time: number) => {
  const value = date(time);

  return value === undefined ? "" : DateTime.formatIso(value);
};

const meta = (record: Recording) => {
  const when = date(record.publishedAt);

  const published =
    when === undefined
      ? ""
      : `<time datetime="${DateTime.formatIso(when)}">${DateTime.formatIntl(when, dateLabel)}</time> · `;

  return `<p class="meta">${published}${clock(record.duration)}</p>`;
};

const navItems = [
  ["/", "Episodes"],
  ["/guests", "Guests"],
  ["/interests", "Interests"],
  ["/references", "References"],
  ["/search", "Search"],
] as const;

const nav = (page: Page) => {
  const current = new URL(page.url).pathname;

  return navItems
    .map(([path, label]) => {
      const selected =
        current === path ||
        current.startsWith(`${path}/`) ||
        (path === "/" && current.startsWith("/episodes/"));

      const key = path === "/search" ? ' aria-keyshortcuts="/"' : "";

      return `<a href="${path}"${selected ? ' aria-current="page"' : ""}${key}>${label}</a>`;
    })
    .join("\n");
};

const canonicalUrl = (page: Page) => {
  const url = new URL(page.url);

  if (page.kind === "search" && page.path.includes("?")) {
    url.search = new URL(page.path, page.url).search;
  }

  url.hash = "";
  url.searchParams.delete("t");

  return url.href;
};

const alt = (page: Page, format: string) => {
  const url = new URL(canonicalUrl(page));
  url.searchParams.delete("t");
  url.pathname = `${url.pathname === "/" ? "/index" : url.pathname}.${format}`;

  return url.href;
};

const youtube = (value: string) => {
  const host = URL.parse(value)?.hostname;

  return (
    host === "youtube.com" ||
    host === "www.youtube.com" ||
    host === "youtu.be" ||
    host === "m.youtube.com"
  );
};

const link = (href: string, title: string) =>
  `<a href="${escape(href)}">${escape(title)}</a>`;

const stamp = (entry: Entry, start: number) =>
  `<a class="stamp" href="${escape(entry.url)}" data-seek="${escape(entry.episodeId ?? "")}" data-at="${start}" aria-label="Play at ${clock(start)}">${clock(start)}</a>`;

const entryHtml = (section: Section, entry: Entry) => {
  const detail =
    entry.text === undefined
      ? ""
      : ` <span class="meta">· ${escape(entry.text)}</span>`;

  if (entry.start === undefined) {
    return `<li>${link(entry.url, entry.title)}${detail}</li>`;
  }

  const time = stamp(entry, entry.start);
  const content = escape(entry.title);

  if (section.title === "Highlights") {
    return `<li><blockquote><p>“${content}”</p>${time}${detail}</blockquote></li>`;
  }

  return `<li class="timed" data-start="${entry.start}">${time}<span>${content}${detail}</span></li>`;
};

const sectionHtml = (section: Section, page: Page) => {
  if (section.entries.length === 0) {
    return "";
  }

  const items = section.entries
    .map((entry) => entryHtml(section, entry))
    .join("\n");

  const passages = section.title === "Passages";
  const transcript = page.kind === "episode" && section.title === "Transcript";
  const ordered = passages || section.title === "Chapters";
  const list = ordered ? "ol" : "ul";
  const title = transcript ? "Read along" : section.title;
  const heading = title === page.title ? "" : `<h2>${escape(title)}</h2>`;

  return `<section>${heading}<${list}${passages ? ' class="passages"' : ""}>${items}</${list}></section>`;
};

const audio = (record: Recording) => {
  const url = escape(record.audio);

  return `<audio controls preload="none" aria-label="${escape(record.title)}" src="${url}"><a href="${url}">Download audio</a></audio>`;
};

const compactRecording = (
  record: Recording,
  entry: Entry | undefined,
  guests: readonly Entry[]
) => {
  const path = `/episodes/${record.id}`;

  const byline = guests.length
    ? guests.map((g) => link(g.url, g.title)).join(", ")
    : escape(entry?.text ?? "");

  const name = byline === "" ? "" : `<span class="meta">${byline}</span>`;

  const portrait =
    record.thumbnail === undefined
      ? ""
      : `<img src="${escape(record.thumbnail)}" width="88" height="88" alt="" loading="lazy" decoding="async">`;

  return `<article id="${escape(record.id)}">
<h3><a href="${escape(path)}">${portrait}${escape(record.title)}</a></h3>
<div class="byline">${name}${meta(record)}</div>
${record.watch ? `<a class="watch" href="${escape(path)}" aria-label="Watch ${escape(record.title)}">Watch</a>` : ""}
<details><summary>Listen</summary>
${audio(record)}
<div class="links">${link(path, "Episode page")}${record.video === undefined ? "" : link(record.video, youtube(record.video) ? "YouTube" : "Watch video")}</div>
</details>
</article>`;
};

const screen = (record: Recording, language: string) => {
  const { watch } = record;

  if (!watch) {
    return "";
  }

  const captions =
    watch.captions === undefined
      ? ""
      : `<track kind="captions" src="${escape(watch.captions)}" srclang="${escape(language)}" label="${language === "en" ? "English" : escape(language)}">`;

  return `<div class="screen">
<video playsinline preload="none" crossorigin="anonymous" poster="${escape(watch.poster)}" aria-label="${escape(record.title)}"><source src="${escape(watch.playback)}" type="application/vnd.apple.mpegurl">${captions}</video>
<a class="play" href="${escape(watch.playback)}" aria-label="Play video"><svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true"><path fill="currentColor" d="M7 3v26l21-13z"/></svg></a>
</div>`;
};

const player = (record: Recording, page: Page, language: string) => {
  const { video } = record;
  const path = `/episodes/${record.id}`;
  const isTranscript = page.kind === "transcript";
  const hosted = page.kind === "episode" && record.watch !== undefined;

  const hasTranscript = page.sections.some(
    (s) =>
      s.title === "Transcript" &&
      s.entries.some((entry) => entry.url.endsWith(`${path}/transcript`))
  );

  const episodeLabel = record.watch ? "Watch episode" : "Episode";

  const related =
    isTranscript || hasTranscript
      ? `<a data-position="reader" href="${escape(isTranscript ? path : `${path}/transcript`)}">${isTranscript ? episodeLabel : "Transcript"}</a>`
      : "";

  const external =
    video !== undefined && youtube(video)
      ? `<a data-position="youtube" href="${escape(video)}">YouTube</a>`
      : "";

  return `<div class="player" data-episode="${escape(record.id)}" data-duration="${record.duration}">
${hosted ? screen(record, language) : ""}
${audio(record)}
<div class="links">${hosted ? '<button type="button" class="mode" hidden>Audio only</button>' : ""}${external || (video === undefined ? "" : link(video, "Watch video"))}${related}${link(record.audio, "Download audio")}</div>
<p class="meta" role="status"></p>
</div>`;
};

const intro = (text: string) => {
  const end = text.indexOf(". ");

  if (text.length < 300 || end === -1) {
    return `<p class="notes">${escape(text)}</p>`;
  }

  return `<p>${escape(text.slice(0, end + 1))}</p><details><summary>About the show</summary><p class="notes">${escape(text.slice(end + 2))}</p></details>`;
};

const header = (library: Library, page: Page) => {
  const home = page.kind === "show";
  const title = escape(library.title);

  const name = home
    ? `<h1>${title}</h1>`
    : `<a class="brand" href="/">${title}</a>`;

  return `<header${home ? "" : ' class="compact"'}>
<a href="/" aria-label="Home"><img src="${library.thumbnail === undefined ? escape(library.cover) : "/cover-320.jpg"}" width="108" height="108" alt=""></a>
<div><div class="byline">${name}<span class="meta">with ${escape(library.author)}</span></div>${home ? intro(page.description) : ""}</div>
</header><nav aria-label="Browse">${nav(page)}</nav>`;
};

const searchForm = (page: Page) => {
  const query = new URL(canonicalUrl(page)).searchParams.get("q") ?? "";

  return `<form action="/search" role="search" method="get">
<input id="q" name="q" type="search" aria-label="Search episodes and transcripts" placeholder="Search episodes and transcripts" value="${escape(query)}">
<button type="submit">Search</button></form>`;
};

const entriesIn = (page: Page, title: string) =>
  page.sections.find((section) => section.title === title)?.entries ?? [];

const main = (library: Library, page: Page) => {
  if (page.kind === "show") {
    const episodes = page.sections.find((s) => s.title === "Episodes");
    const byUrl = new Map(library.pages.map((item) => [item.url, item]));

    const featured = library.pages.find(
      (item) =>
        item.kind === "interest" && entriesIn(item, "Highlights").length >= 2
    );

    const question =
      featured !== undefined && featured.description !== ""
        ? `<p class="question">${link(featured.url, featured.description)}</p>`
        : "";

    const entries = new Map(
      episodes?.entries.map((entry) => [entry.episodeId, entry])
    );

    const other = page.sections
      .map((s) => (s === episodes ? "" : sectionHtml(s, page)))
      .join("");

    const list = page.recordings.map((record) => {
      const entry = entries.get(record.id);
      const detail = entry === undefined ? undefined : byUrl.get(entry.url);

      return compactRecording(
        record,
        entry,
        detail ? entriesIn(detail, "Guests") : []
      );
    });

    return `${other}${question}<section><h2>Episodes</h2>${list.join("\n")}</section>`;
  }

  const [current] = page.recordings;

  const introText = page.description
    ? `<p class="notes">${escape(page.description)}</p>`
    : "";

  return `<h1>${escape(page.title)}</h1>
${current ? meta(current) : ""}
${page.kind === "search" ? searchForm(page) : ""}
${current ? player(current, page, library.language) : ""}
${introText}
${page.sections.map((section) => sectionHtml(section, page)).join("\n")}`;
};

const summary = (library: Library, page: Page) => {
  if (page.kind === "transcript") {
    return `Read the transcript of ${page.recordings[0]?.title ?? page.title} on ${library.title}.`;
  }

  if (page.kind === "guest" && page.description.trim() !== "") {
    return `${page.title} · ${page.description}. Conversations with ${library.author} on ${library.title}.`;
  }

  if (page.description.trim() !== "") {
    return page.description;
  }

  const [first] = entriesIn(page, "Mentions");

  if (first?.text !== undefined) {
    return `${page.title} on ${library.title}. ${first.text}`;
  }

  if (page.kind === "guest") {
    return `Listen to ${page.title} in conversation with ${library.author} on ${library.title}.`;
  }

  if (page.kind === "search") {
    return `Search ${library.title} episodes and transcripts.`;
  }

  const examples = page.sections
    .flatMap((s) => s.entries.map((e) => e.title))
    .slice(0, 5);

  const sample = examples.length ? ` Browse ${examples.join(", ")}.` : "";

  return `${page.title} from ${library.title} with ${library.author}.${sample}`;
};

const excerpt = (text: string) => {
  const prose = text.replaceAll(/\s+/gu, " ").trim();

  if (prose.length <= 165) {
    return prose;
  }

  const sentence = prose.lastIndexOf(". ", 164);

  if (sentence >= 105) {
    return prose.slice(0, sentence + 1);
  }

  const cut = prose.lastIndexOf(" ", 162);

  return `${prose.slice(0, cut > 100 ? cut : 162)}…`;
};

const episodeSchema = (
  page: Page,
  recording: Recording,
  language: string,
  description: string
) => {
  const chapters = entriesIn(page, "Chapters");
  const duration = `PT${recording.duration}S`;

  const hasPart = chapters.map((chapter, index) => ({
    "@type": "Clip",
    name: chapter.title,
    url: chapter.url,
    startOffset: chapter.start,
    endOffset: chapters[index + 1]?.start ?? recording.duration,
  }));

  const { watch } = recording;

  return {
    "@type": "PodcastEpisode",
    datePublished: iso(recording.publishedAt),
    duration,
    contributor: entriesIn(page, "Guests").map((guest) => ({
      "@type": "Person",
      name: guest.title,
      url: guest.url,
    })),
    associatedMedia: {
      "@type": "AudioObject",
      contentUrl: recording.audio,
      duration,
      hasPart,
    },
    video: watch && {
      "@type": "VideoObject",
      name: page.title,
      description,
      url: canonicalUrl(page),
      contentUrl: watch.playback,
      thumbnailUrl: watch.poster,
      uploadDate: iso(watch.uploadedAt),
      caption:
        watch.captions === undefined
          ? undefined
          : {
              "@type": "MediaObject",
              contentUrl: watch.captions,
              encodingFormat: "text/vtt",
              inLanguage: language,
            },
      inLanguage: language,
      duration,
      hasPart,
    },
    sameAs: recording.video,
  };
};

const structured = (library: Library, page: Page, description: string) => {
  const series = {
    "@type": "PodcastSeries",
    name: library.title,
    url: `${library.origin}/`,
    author: { "@type": "Person", name: library.author },
    image: library.cover,
    webFeed: library.rss,
  };

  const base = {
    "@context": "https://schema.org",
    name: page.title,
    url: canonicalUrl(page),
    image: library.cover,
    inLanguage: library.language,
    description,
  };

  const [current] = page.recordings;

  if (page.kind === "show") {
    return {
      ...base,
      ...series,
      episode: page.recordings.map((record) => ({
        "@type": "PodcastEpisode",
        name: record.title,
        url: `${library.origin}/episodes/${record.id}`,
        datePublished: iso(record.publishedAt),
      })),
    };
  }

  if (page.kind === "episode" && current) {
    return {
      ...base,
      ...episodeSchema(page, current, library.language, description),
      partOfSeries: series,
    };
  }

  if (page.kind === "guest") {
    return {
      ...base,
      "@type": "ProfilePage",
      mainEntity: {
        "@type": "Person",
        name: page.title,
        url: base.url,
        description,
      },
    };
  }

  if (page.kind === "transcript" && current) {
    return {
      ...base,
      "@type": "WebPage",
      about: {
        "@type": "PodcastEpisode",
        name: current.title,
        url: `${library.origin}/episodes/${current.id}`,
      },
    };
  }

  if (page.kind === "index") {
    return {
      ...base,
      "@type": "CollectionPage",
      mainEntity: {
        "@type": "ItemList",
        itemListElement: page.sections
          .flatMap((s) => s.entries)
          .map((entry, i) => ({
            "@type": "ListItem",
            position: i + 1,
            url: entry.url,
            name: entry.title,
          })),
      },
    };
  }

  if (page.kind === "reference" || page.kind === "interest") {
    return {
      ...base,
      "@type": "WebPage",
      about: {
        "@type": "Thing",
        name: page.title,
        sameAs: entriesIn(page, "Source").map((e) => e.url),
      },
      citation: entriesIn(page, "Mentions").map((e) => ({
        "@type": "Clip",
        name: e.text ?? e.title,
        url: e.url,
        startOffset: e.start,
      })),
    };
  }

  return { ...base, "@type": "WebPage" };
};

const titleFor = (library: Library, page: Page) => {
  if (page.kind === "show") {
    return `${library.title} with ${library.author} | ${library.subject ?? "Podcast"}`;
  }

  if (page.kind === "guest") {
    return `${page.title} on ${library.title} with ${library.author}`;
  }

  if (page.kind === "reference") {
    return `${page.title} | References | ${library.title}`;
  }

  if (page.kind === "interest") {
    return `${page.title} | Interests | ${library.title}`;
  }

  return `${page.title} | ${library.title}`;
};

const sourceLink = (repo: string | undefined) =>
  repo === undefined
    ? ""
    : `<a class="source" href="${escape(repo)}" aria-label="Host your own podcast · Source on GitHub"><svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82A7.65 7.65 0 018 3.86a7.65 7.65 0 012 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8Z"/></svg> Host your own</a>`;

export const renderHtml = (
  library: Library,
  page: Page,
  config: typeof ShowPageConfig.Type,
  tools: readonly PublicTool[]
): string => {
  const title = escape(titleFor(library, page));
  const canonical = escape(canonicalUrl(page));
  const episode = page.kind === "episode" ? page.recordings[0] : undefined;
  const watch = episode?.watch;
  const cover = escape(watch?.poster ?? library.cover);
  const imageAlt = watch ? title : `${escape(library.title)} cover`;
  const prose = summary(library, page);
  const description = escape(excerpt(prose));
  const rss = escape(library.rss);
  const md = escape(alt(page, "md"));
  const json = escape(alt(page, "json"));

  const schema = JSON.stringify(structured(library, page, prose)).replaceAll(
    "<",
    "\\u003c"
  );

  const listen = (config.listenLinks ?? [])
    .map((item) => link(item.url, item.label))
    .join("\n");

  const catalog = tools.map(({ name, description: help, inputSchema }) => ({
    name,
    description: help,
    inputSchema,
  }));

  return `<!doctype html>
<html lang="${escape(library.language)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description}">
<link rel="canonical" href="${canonical}">
${page.kind === "search" ? '<meta name="robots" content="noindex,follow">' : '<meta name="robots" content="max-image-preview:large,max-video-preview:-1,max-snippet:-1">'}
<link rel="alternate" type="${feedContentType}" href="${rss}" title="${escape(library.title)}">
<link rel="alternate" type="text/markdown" href="${md}">
<link rel="alternate" type="application/json" href="${json}">
<meta property="og:type" content="${watch ? "video.episode" : "website"}">
${
  episode && watch
    ? `<meta property="og:video" content="${escape(watch.playback)}">
<meta property="og:video:type" content="application/vnd.apple.mpegurl">
<meta property="video:duration" content="${Math.floor(episode.duration)}">`
    : ""
}
<meta property="og:site_name" content="${escape(library.title)}">
<meta property="og:url" content="${canonical}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:image" content="${cover}">
<meta property="og:image:alt" content="${imageAlt}">
<meta name="twitter:card" content="${watch ? "summary_large_image" : "summary"}">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${description}">
<meta name="twitter:image" content="${cover}">
<meta name="twitter:image:alt" content="${imageAlt}">
${config.appleId === undefined ? "" : `<meta name="apple-itunes-app" content="app-id=${escape(config.appleId)}">`}
<script type="application/ld+json">${schema}</script>
<script type="module" src="/reader.js" data-tools="${escape(JSON.stringify(catalog))}"></script>
<style>${wikiStyle}</style>
</head>
<body>
<a class="skip" href="#reader-main">Skip to content</a>
${header(library, page)}
<main id="reader-main" tabindex="-1">${main(library, page)}</main>
<footer>
<a href="${rss}">RSS feed</a>
${listen}
<a href="${md}">Markdown</a>
<a href="${json}">JSON</a>
<a href="/llms.txt">Agent guide</a>
${sourceLink(config.sourceRepo)}
</footer>
</body>
</html>`;
};

const mdText = (value: string) =>
  value
    .replaceAll("\\", "\\\\")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("*", "\\*")
    .replaceAll("_", "\\_")
    .replaceAll("`", "\\`");

const mdLink = (title: string, url: string) =>
  `[${mdText(title).replaceAll("\n", " ")}](<${url.replaceAll("<", "%3C").replaceAll(">", "%3E").replaceAll("\n", "%0A").replaceAll("\r", "%0D")}>)`;

const mdEntry = (entry: Entry) => {
  const text = entry.text === undefined ? "" : ` · ${mdText(entry.text)}`;

  if (entry.start === undefined) {
    return `- ${mdLink(entry.title, entry.url)}${text}`;
  }

  return `- ${mdLink(clock(entry.start), entry.url)} ${mdText(entry.title)}${text}`;
};

const mdRecording = (record: Recording) =>
  [
    `${iso(record.publishedAt).slice(0, 10)} · ${clock(record.duration)}`,
    mdLink("Audio", record.audio),
    ...(record.watch === undefined
      ? []
      : [mdLink("Watch video (HLS)", record.watch.playback)]),
    ...(record.watch?.captions === undefined
      ? []
      : [mdLink("Captions (WebVTT)", record.watch.captions)]),
    ...(record.video === undefined
      ? []
      : [mdLink(youtube(record.video) ? "YouTube" : "Video", record.video)]),
    ...(record.chapters === undefined
      ? []
      : [mdLink("Chapters", record.chapters)]),
    ...record.transcripts.map((entry) => mdLink(entry.title, entry.url)),
  ].join(" · ");

export const renderMarkdown = (library: Library, page: Page): string => {
  const episodes = new Map(
    page.recordings.map((record) => [record.id, record])
  );

  const lines = [
    `# ${mdText(page.title)}`,
    `${mdLink(library.title, `${library.origin}/`)} · ${mdText(library.author)} · ${mdLink("RSS feed", library.rss)} · ${mdLink("Agent guide", `${library.origin}/llms.txt`)}`,
    mdText(page.description),
  ];

  if (page.kind !== "show") {
    lines.push(...page.recordings.map(mdRecording));
  }

  for (const section of page.sections) {
    if (section.entries.length === 0) {
      continue;
    }

    const rows = section.entries.map((entry) => {
      const recording =
        entry.episodeId === undefined
          ? undefined
          : episodes.get(entry.episodeId);

      return recording && page.kind === "show"
        ? `${mdEntry(entry)}\n  - ${mdRecording(recording)}`
        : mdEntry(entry);
    });

    lines.push(`## ${mdText(section.title)}`, rows.join("\n"));
  }

  lines.push(
    navItems
      .map(([path, label]) => mdLink(label, library.origin + path))
      .join(" · ")
  );

  return `${lines.join("\n\n")}\n`;
};
