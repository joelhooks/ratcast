import { expect, it } from "@effect/vitest";
import { ShowSlug } from "@ratcast/domain/Podcast/Podcast.id";
import type { Library, Page } from "@ratcast/reader/Types";
import * as Effect from "effect/Effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { AttachPlayer } from "../src/client/Playback.ts";
import { Message, Intent } from "../src/ReaderModel.ts";
import { readerPage } from "../src/ReaderView.ts";
import { readerScript, renderHtml, renderMarkdown } from "../src/WikiReader.ts";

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
        { title: "en · SRT", url: `${origin}/media/studio/testing.srt` },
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

const render = (page: Page) => renderHtml(library, page, config);

it.effect(
  "episode links retain positions while all page representations share the clean URL",
  () =>
    Effect.gen(function* episodeLinks() {
      const html = yield* render({ ...episode, url: `${url}?t=67` });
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
      expect(html).toContain('src="/reader.js"');
      expect(html).not.toContain("data-tools");
      expect(readerScript).toContain('"name":"search"');
      expect(readerScript).toContain("context.registerTool");
      const markdown = renderMarkdown(library, episode);
      expect(markdown).toContain(`[1:07](<${url}?t=67>) A second idea`);
      expect(markdown).not.toContain("<script>");
    })
);

it.effect(
  "people, transcripts and search responses have distinct metadata",
  () =>
    Effect.gen(function* pageMetadata() {
      const guest = yield* render({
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
      expect(guest).not.toContain("reader-state");
      expect(guest).not.toContain("/wiki.js");

      const transcript = yield* render({
        ...episode,
        kind: "transcript",
        title: "Transcript · The recording",
        url: `${url}/transcript`,
      });

      expect(transcript).toContain("Read the transcript of The recording");

      const search = yield* render({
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
      expect(search).not.toContain("reader-state");
      expect(search).not.toContain("/wiki.js");
      expect(search).toContain('value="&quot;&amp;&lt;"');
      expect(search).toContain(
        'href="https://podcast.example.test/search.md?q=%22%26%3C"'
      );
    })
);

it.effect(
  "episode thumbnails share the title link and preserve text-only episodes",
  () =>
    Effect.gen(function* portraits() {
      const show = {
        ...episode,
        kind: "show" as const,
        path: "/",
        url: `${origin}/`,
        sections: [],
      };

      expect(yield* render(show)).not.toContain("thumbnail.webp");

      const recordings = episode.recordings.flatMap((record) =>
        ["testing", "second", "third"].map((id) => ({
          ...record,
          id,
          thumbnail: `${origin}/episodes/${id}/thumbnail.webp`,
        }))
      );

      const html = yield* render({ ...show, recordings });
      expect(html).toContain(
        `<a href="/episodes/testing"><img src="${url}/thumbnail.webp" width="88" height="88" alt decoding="async">The recording</a>`
      );
      expect(html.match(/loading="lazy"/gu)).toHaveLength(1);
    })
);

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

it.effect(
  "uses a lightweight player poster while keeping the original social card",
  () =>
    Effect.gen(function* preview() {
      const image = `${origin}/preview.webp`;

      const html = yield* renderHtml(
        library,
        {
          ...hosted,
          recordings: hosted.recordings.map((record) => ({
            ...record,
            watch: { ...watch, preview: image },
          })),
        },
        { ...config, revision: "release-2" }
      );

      expect(html).toContain(
        `<img class="preview" alt src="${image}" fetchpriority="high" decoding="sync">`
      );
      expect(html).toContain(`poster="${image}"`);
      expect(html).toContain(`as="image" href="${image}"`);
      expect(html).toContain(
        'property="og:image" content="https://image.example.test/testing.jpg?time=2&amp;width=1280"'
      );
      expect(html).toContain('src="/wiki.js?v=release-2"');
    })
);

it.effect(
  "the hosted player and chapter metadata describe the same watch page",
  () =>
    Effect.gen(function* videoSchema() {
      const html = yield* render(hosted);
      expect(html).toContain(`<link rel="icon" href="${library.cover}">`);
      expect(html).toContain("<media-controller");
      expect(html).toContain("<media-captions-button");
      expect(html).toContain("<media-fullscreen-button");
      expect(html).toContain("<media-time-range");
      expect(html).toContain('id="reader-state"');
      expect(html).toContain('src="/wiki.js"');
      expect(html).toContain('rel="modulepreload" href="/controls.js"');
      expect(html).toContain(
        'rel="preload" as="image" href="https://image.example.test/testing.jpg?time=2&amp;width=1280" fetchpriority="high"'
      );
      expect(html).toContain('download="testing.srt"');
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
      expect(html).toContain(
        'name="twitter:card" content="summary_large_image"'
      );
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
    })
);

it.effect(
  "the episode list links to the watch page without loading video embeds",
  () =>
    Effect.gen(function* episodeList() {
      const show = yield* render({
        ...hosted,
        kind: "show",
        path: "/",
        url: origin,
      });

      expect(show).toContain('class="watch" href="/episodes/testing"');
      expect(show).toContain("<summary>Listen</summary>");
      expect(show).not.toContain("<video");
      expect(show).not.toContain("VideoObject");
      expect(show).toContain('src="/reader.js"');
      expect(show).not.toContain("reader-state");
      expect(show).not.toContain("/wiki.js");
      expect(show).not.toContain("/controls.js");
      expect(show).not.toContain("image.example.test");
    })
);

it.effect(
  "transcripts and external links keep the audio player without claiming hosted video",
  () =>
    Effect.gen(function* audioPages() {
      const transcript = yield* render({
        ...hosted,
        kind: "transcript",
        url: `${url}/transcript`,
      });

      expect(transcript).toContain(
        'data-position="reader" href="/episodes/testing">Watch episode'
      );

      for (const html of [transcript, yield* render(episode)]) {
        expect(html).toContain("<audio controls");
        expect(html).toContain('id="reader-state"');
        expect(html).toContain('src="/wiki.js"');
        expect(html).not.toContain("<video");
        expect(html).not.toContain("VideoObject");
        expect(html).not.toContain('class="mode"');
      }
    })
);

it.effect(
  "the optional self-hosting link points to the configured project",
  () =>
    Effect.gen(function* sourceLink() {
      const sourceRepo = "https://github.com/example/podcast";

      const html = yield* renderHtml(library, episode, {
        ...config,
        sourceRepo,
      });

      expect(html).toContain(`class="source" href="${sourceRepo}"`);
      expect(html).toContain("Host your own");
      expect(yield* render(episode)).not.toContain('class="source"');
    })
);

it.effect(
  "Effect UI keeps chapter requests and timestamps when switching between Media Chrome players",
  () =>
    Effect.gen(function* readerInteraction() {
      const scene = yield* HtmlScene.make(readerPage(AttachPlayer), {
        title: library.title,
        author: library.author,
        language: library.language,
        cover: library.cover,
        rss: library.rss,
        page: hosted,
        md: `${url}.md`,
        json: `${url}.json`,
        guests: {},
        listen: [],
      });

      scene.mounted(
        AttachPlayer,
        Message.ChangedSurface({ surface: "Poster", notice: "" })
      );
      scene
        .click(HtmlLocator.role("link", { name: "Play video" }))
        .expectMount(
          AttachPlayer({ sequence: 1, intent: Intent.cases.Start.make({}) })
        );
      scene.mounted(
        AttachPlayer,
        Message.ChangedSurface({ surface: "Video", notice: "" })
      );
      scene
        .click(HtmlLocator.role("link", { name: "Play at 1:07" }))
        .expectMount(
          AttachPlayer({
            sequence: 2,
            intent: Intent.cases.Seek.make({ seconds: 67 }),
          })
        );
      scene.mounted(AttachPlayer, Message.ChangedPosition({ position: 67.1 }));
      scene
        .click(HtmlLocator.role("button", { name: "Audio only" }))
        .expectMount(
          AttachPlayer({ sequence: 3, intent: Intent.cases.Switch.make({}) })
        );
      scene.mounted(
        AttachPlayer,
        Message.ChangedSurface({ surface: "Audio", notice: "" })
      );
      scene
        .expect(HtmlLocator.role("button", { name: "Watch video" }))
        .toExist();
      scene
        .expect(Locator.attr("data-position", "reader"))
        .toHaveAttribute("href", "/episodes/testing/transcript?t=67");
      scene
        .expect(HtmlLocator.role("link", { name: "YouTube" }))
        .toHaveAttribute("href", "https://www.youtube.com/watch?v=abc&t=67s");
    })
);
