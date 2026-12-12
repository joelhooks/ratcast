import type { Entry, Library, Page, Recording } from "@ratcast/reader/Types";
import * as Effect from "effect/Effect";
import { HtmlServer } from "effect/ui/html";

import { feedContentType } from "./Keys.ts";
import { youtube } from "./PlaybackView.ts";
import { readerPage, clock, iso, navItems } from "./ReaderView.ts";
import type { ShowPageConfig } from "./ShowPageConfig.ts";
import { hasVideo, pageScript } from "./WikiClient.ts";
import { wikiStyle } from "./WikiStyle.ts";

export { readerScript } from "./WikiClient.ts";

const escape = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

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

const entriesIn = (page: Page, title: string) =>
  page.sections.find((section) => section.title === title)?.entries ?? [];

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

const episodeList = (library: Library) => {
  const featured = library.pages.find(
    (p) => p.kind === "interest" && entriesIn(p, "Highlights").length >= 2
  );

  const guests = Object.fromEntries(
    library.pages.flatMap((item) => {
      const [record] = item.recordings;

      return item.kind === "episode" && record
        ? [[record.id, entriesIn(item, "Guests")]]
        : [];
    })
  );

  return {
    guests,
    featured:
      featured !== undefined && featured.description !== ""
        ? { url: featured.url, title: featured.description }
        : undefined,
  };
};

const reader = readerPage();

export type RenderConfig = typeof ShowPageConfig.Type & {
  readonly portraits?: ReadonlyMap<string, string>;
  readonly posters?: ReadonlyMap<string, string>;
  readonly revision?: string | undefined;
};

const posterHint = (watch: Recording["watch"]) =>
  watch
    ? `<link rel="preload" as="image" href="${escape(watch.preview ?? watch.poster)}" fetchpriority="high">`
    : "";

const presentation = (watch: Recording["watch"], config: RenderConfig) => {
  const frame =
    watch?.preview === undefined
      ? undefined
      : config.posters?.get(watch.preview);

  return frame === undefined
    ? { component: reader, hint: posterHint(watch) }
    : { component: readerPage(undefined, frame), hint: "" };
};

const coverImage = (library: Library, config: RenderConfig) => {
  if (config.coverIcon?.cover === library.cover) {
    return config.coverIcon.data;
  }

  return library.thumbnail === undefined ? library.cover : "/cover-320.jpg";
};

const showPortraits = (page: Page, config: RenderConfig) => {
  if (page.kind !== "show" || !config.portraits) {
    return page;
  }

  const { portraits } = config;

  const recordings = page.recordings.map((record) => {
    const thumbnail =
      record.thumbnail === undefined
        ? undefined
        : portraits.get(record.thumbnail);

    return thumbnail === undefined ? record : { ...record, thumbnail };
  });

  return { ...page, recordings };
};

export const renderHtml = Effect.fn("Reader.renderHtml")(function* renderHtml(
  library: Library,
  page: Page,
  config: RenderConfig
) {
  const title = escape(titleFor(library, page));
  const canonical = escape(canonicalUrl(page));
  const episode = page.kind === "episode" ? page.recordings[0] : undefined;
  const watch = episode?.watch;
  const { component, hint } = presentation(watch, config);
  const cover = escape(watch?.poster ?? library.cover);

  const icon = coverImage(library, config);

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

  const revision =
    config.revision === undefined
      ? ""
      : `?v=${encodeURIComponent(config.revision)}`;

  const home = page.kind === "show";
  const hydrate = hasVideo(page);

  const rendered = yield* HtmlServer.renderToHtml(
    component,
    {
      title: library.title,
      author: library.author,
      language: library.language,
      cover: icon,
      rss: library.rss,
      md: alt(page, "md"),
      json: alt(page, "json"),
      listen: config.listenLinks ?? [],
      ...(home ? episodeList(library) : { guests: {} }),
      sourceRepo: config.sourceRepo,
      page: showPortraits(page, config),
    },
    { includeProps: hydrate, static: true }
  );

  return `<!doctype html>
<html lang="${escape(library.language)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
${hint}
<title>${title}</title>
<meta name="description" content="${description}">
<link rel="canonical" href="${canonical}">
<link rel="icon" href="${escape(icon)}">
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
<script type="module"${hydrate ? ` id="start-player" data-src="/wiki.js${revision}"` : ""}>${pageScript(page)}</script>
<style>${wikiStyle}</style>
</head>
<body>
<div id="reader">${rendered.html}</div>
${hydrate ? `<script id="reader-state" type="application/json">${HtmlServer.serializeState(rendered.state)}</script>` : ""}
</body>
</html>`;
});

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
