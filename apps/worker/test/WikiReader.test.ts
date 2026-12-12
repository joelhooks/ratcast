import { ShowSlug } from "@ratcast/domain/Podcast/Podcast.id";
import type { Library, Page } from "@ratcast/reader/Types";
import { expect, test } from "vitest";

import { renderHtml, renderMarkdown } from "../src/WikiReader.ts";

const origin = "https://podcast.example.test";

const library: Library = {
  title: "Studio Hour",
  author: "The host",
  generation: 7,
  cover: `${origin}/media/studio/cover.png`,
  rss: `${origin}/shows/studio/feed.xml`,
  origin,
  language: "en",
  pages: [],
};

const config = { homeShow: ShowSlug.make("studio") };

const url = `${origin}/episodes/testing`;

const episode: Page = {
  path: "/episodes/testing",
  url,
  kind: "episode",
  title: 'A guest & a "story"',
  description: "Escaping </script><script>malformed markup</script>",
  recordings: [
    {
      id: "testing",
      title: "The recording",
      duration: 112,
      publishedAt: 0,
      audio: `${origin}/media/studio/testing.mp3`,
      video: "https://www.youtube.com/watch?v=abc",
      transcripts: [
        { title: "English", url: `${origin}/media/studio/testing.vtt` },
      ],
    },
  ],
  sections: [
    {
      title: "Chapters",
      entries: [
        { title: "Opening", episodeId: "testing", start: 0, url: `${url}?t=0` },
        {
          title: "A second idea",
          episodeId: "testing",
          start: 67,
          url: `${url}?t=67`,
        },
      ],
    },
    {
      title: "Transcript",
      entries: [{ title: "Transcript", url: `${url}/transcript` }],
    },
  ],
};

const render = (page: Page) =>
  renderHtml(library, page, config, [
    {
      name: "find",
      description: 'Find "passages" & <topics>',
      inputSchema: { type: "object" },
    },
  ]);

test("episode links retain positions while all page representations share the clean URL", () => {
  const html = render({ ...episode, url: `${url}?t=67` });
  expect(html).toContain(`<link rel="canonical" href="${url}">`);
  expect(html).toContain(`type="text/markdown" href="${url}.md"`);
  expect(html).toContain(`type="application/json" href="${url}.json"`);
  expect(html).toContain(`href="${url}?t=67"`);
  expect(html).toContain('preload="none"');
  expect(html).toContain('data-position="youtube"');
  expect(html).toContain('data-position="reader"');
  expect(html).toContain('"@type":"PodcastEpisode"');
  expect(html).toContain('"startOffset":67,"endOffset":112');
  expect(html).not.toContain("<script>");
  expect(html).toContain('src="/reader.js" data-tools="');
  expect(html).toContain("&amp; &lt;topics&gt;");
  const markdown = renderMarkdown(library, episode);
  expect(markdown).toContain(`[1:07](<${url}?t=67>) A second idea`);
  expect(markdown).not.toContain("<script>");
});

test("people, transcripts and search responses have distinct metadata", () => {
  const guest = render({
    ...episode,
    kind: "guest",
    recordings: [],
    sections: [],
    title: "A Guest",
    description: "",
    path: "/guests/a",
    url: `${origin}/guests/a`,
  });

  expect(guest).toContain('"@type":"Person"');
  expect(guest).toContain("Listen to A Guest");

  const transcript = render({
    ...episode,
    kind: "transcript",
    title: "Transcript · The recording",
    url: `${url}/transcript`,
  });

  expect(transcript).toContain("Read the transcript of The recording");

  const search = render({
    ...episode,
    kind: "search",
    recordings: [],
    sections: [],
    title: "Search",
    description: "",
    path: "/search",
    url: `${origin}/search?q=%22%26%3C`,
  });

  expect(search).toContain('content="noindex,follow"');
  expect(search).toContain('value="&quot;&amp;&lt;"');
  expect(search).toContain(
    'href="https://podcast.example.test/search.md?q=%22%26%3C"'
  );
});

test("episode thumbnails share the title link and preserve text-only episodes", () => {
  const show = {
    ...episode,
    kind: "show" as const,
    path: "/",
    url: `${origin}/`,
    sections: [],
  };

  expect(render(show)).not.toContain("thumbnail.webp");

  const recordings = episode.recordings.map((record) => ({
    ...record,
    thumbnail: `${url}/thumbnail.webp`,
  }));

  const html = render({ ...show, recordings });
  expect(html).toContain(
    `<a href="/episodes/testing"><img src="${url}/thumbnail.webp" width="88" height="88" alt="" loading="lazy" decoding="async">The recording</a>`
  );
});

const watch = {
  playback: "https://stream.example.test/testing.m3u8",
  poster: "https://image.example.test/testing.jpg?time=2&width=1280",
  uploadedAt: 1_704_067_200_000,
  captions: `${origin}/media/studio/testing.vtt`,
};

const hosted: Page = {
  ...episode,
  url: `${url}?t=67`,
  recordings: episode.recordings.map((record) => ({ ...record, watch })),
};

test("the hosted player and chapter metadata describe the same watch page", () => {
  const html = render(hosted);
  expect(html).toContain('<video playsinline preload="none"');
  expect(html).toContain(`<source src="${watch.playback}"`);
  expect(html).toContain(`<track kind="captions" src="${watch.captions}"`);
  expect(html).toContain(
    'poster="https://image.example.test/testing.jpg?time=2&amp;width=1280"'
  );
  expect(html).toContain('<audio controls preload="none"');
  expect(html).toContain('data-position="youtube"');
  expect(html).toContain('class="mode"');
  expect(html).toContain('property="og:type" content="video.episode"');
  expect(html).toContain('name="twitter:card" content="summary_large_image"');
  expect(html).not.toContain("<script>");

  const schema = html
    .split('<script type="application/ld+json">')[1]
    ?.split("</script>")[0];

  expect(JSON.parse(schema ?? "null")).toMatchObject({
    "@type": "PodcastEpisode",
    url,
    associatedMedia: { "@type": "AudioObject" },
    video: {
      "@type": "VideoObject",
      name: hosted.title,
      description: hosted.description,
      url,
      contentUrl: watch.playback,
      thumbnailUrl: watch.poster,
      caption: { contentUrl: watch.captions, encodingFormat: "text/vtt" },
      uploadDate: "2024-01-01T00:00:00.000Z",
      duration: "PT112S",
      hasPart: [
        {
          "@type": "Clip",
          name: "Opening",
          startOffset: 0,
          endOffset: 67,
          url: `${url}?t=0`,
        },
        {
          "@type": "Clip",
          name: "A second idea",
          startOffset: 67,
          endOffset: 112,
          url: `${url}?t=67`,
        },
      ],
    },
  });
  const markdown = renderMarkdown(library, hosted);
  expect(markdown).toContain(`[Watch video (HLS)](<${watch.playback}>)`);
  expect(markdown).toContain(`[Captions (WebVTT)](<${watch.captions}>)`);
});

test("the episode list links to the watch page without loading video embeds", () => {
  const show = render({ ...hosted, kind: "show", path: "/", url: origin });
  expect(show).toContain('class="watch" href="/episodes/testing"');
  expect(show).toContain("<summary>Listen</summary>");
  expect(show).not.toContain("<video");
  expect(show).not.toContain("VideoObject");
});

test("transcripts and external links keep the audio player without claiming hosted video", () => {
  const transcript = render({
    ...hosted,
    kind: "transcript",
    url: `${url}/transcript`,
  });

  expect(transcript).toContain(
    'data-position="reader" href="/episodes/testing">Watch episode'
  );

  for (const html of [transcript, render(episode)]) {
    expect(html).toContain("<audio controls");
    expect(html).not.toContain("<video");
    expect(html).not.toContain("VideoObject");
    expect(html).not.toContain('class="mode"');
  }
});

test("the optional self-hosting link points to the configured project", () => {
  const sourceRepo = "https://github.com/example/podcast";
  const html = renderHtml(library, episode, { ...config, sourceRepo }, []);
  expect(html).toContain(`class="source" href="${sourceRepo}"`);
  expect(html).toContain("Host your own");
  expect(render(episode)).not.toContain('class="source"');
});
