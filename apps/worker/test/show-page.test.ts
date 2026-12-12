import { VideoSource } from "@ratcast/reader/Video";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import { expect } from "vitest";

import RatcastTestWorker from "./fixtures/RatcastTestWorker.ts";
import {
  auth,
  episodeFor,
  harness,
  jsonBody,
  ratcast,
  settingsFor,
  token,
  waitFor,
} from "./support.ts";

const { test } = harness("show-page");

const slug = "public-show";

const config = ConfigProvider.fromUnknown({
  RATCAST_OPERATOR_TOKEN: token,
  RATCAST_STATS_KEY: "synthetic-stats-key",
  RATCAST_SHOW_PAGE: JSON.stringify({
    homeShow: slug,
    appleId: "42",
    listenLinks: [
      {
        label: 'Listen & "share"',
        url: "https://listen.example.test/?a=1&b=2",
      },
    ],
  }),
});

const epoch = Date.UTC(2025, 0, 2);

test.provider(
  "show and episode pages follow the live release, never draft edits or downloads",
  (stack) =>
    Effect.gen(function* showPage() {
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors; the local test closes them with orDie.
      const worker = yield* stack.deploy(RatcastTestWorker).pipe(Effect.orDie);
      const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);
      const api = ratcast(url);

      const settings = {
        ...settingsFor(slug, url),
        title: 'Show <em> & "title"',
        description: 'Résumé </title><script>alert("x")</script>',
      };

      expect((yield* api.call("/")).status).toBe(404);
      expect(
        (yield* api.command("CreateShow", slug, "create-show", { settings }))
          .status
      ).toBe(200);
      expect(
        (yield* api.upload(slug, "cover.png", "image/png", 512)).status
      ).toBe(201);
      expect((yield* api.call("/")).status).toBe(404);

      for (const [id, publishedAt] of [
        ["old", epoch - 86_400_000],
        ["new", epoch],
      ] as const) {
        expect(
          (yield* api.upload(
            slug,
            `episodes/${id}.mp3`,
            "audio/mpeg",
            2000,
            30
          )).status
        ).toBe(201);

        const episode = {
          ...episodeFor(id, 2000),
          publishedAt,
          title: `${id} <clip>`,
          notes: 'A guest & a "story"',
        };

        expect(
          (yield* api.command("PutEpisode", slug, `put-${id}`, { episode }))
            .status
        ).toBe(200);
      }

      expect((yield* api.call("/")).status).toBe(404);
      expect(
        (yield* api.command("Publish", slug, "publish-first", {
          releaseId: "first",
        })).status
      ).toBe(200);

      const page = yield* waitFor(
        "committed show page",
        api.call("/"),
        ({ status }) => status === 200,
        20_000
      );

      const feed = yield* api.call(`/shows/${slug}/feed.xml`);
      const head = yield* api.call("/", { method: "HEAD" });
      expect(head.headers).toMatchObject({
        "content-type": "text/html; charset=utf-8",
        "cache-control": feed.headers["cache-control"],
        "x-ratcast-generation": feed.headers["x-ratcast-generation"],
      });
      expect([head.status, head.bytes]).toEqual([200, 0]);
      expect(page.headers["content-type"]).toBe(head.headers["content-type"]);
      expect(page.text).toContain(
        "<h1>Show &lt;em&gt; &amp; &quot;title&quot;</h1>"
      );
      expect(page.text).toContain("Résumé &lt;/title&gt;&lt;script&gt;");
      expect(page.text).not.toContain("<script>");
      expect(page.text).not.toContain(settings.ownerEmail);
      expect(page.text).toContain(
        '<link rel="alternate" type="application/rss+xml"'
      );
      expect(page.text).toContain(
        `<meta property="og:image" content="${settings.publicBase}/media/${slug}/cover.png">`
      );
      expect(page.text).toContain(
        `<meta name="twitter:image" content="${settings.publicBase}/media/${slug}/cover.png">`
      );
      expect(page.text).toContain(
        '<meta name="apple-itunes-app" content="app-id=42">'
      );
      expect(page.text).toContain(
        'https://listen.example.test/?a=1&amp;b=2">Listen &amp; &quot;share&quot;'
      );
      expect(page.text).toContain(
        '<time datetime="2025-01-02T00:00:00.000Z">Jan 2, 2025</time> · 0:30'
      );
      expect(page.text).toContain(
        '<a href="/episodes/new">new &lt;clip&gt;</a>'
      );
      expect(page.text.indexOf('id="new"')).toBeLessThan(
        page.text.indexOf('id="old"')
      );
      const media = `/media/${slug}/episodes/new.mp3`;
      expect(page.text).toContain(
        `<audio controls preload="none" aria-label="new &lt;clip&gt;" src="${settings.publicBase}${media}">`
      );
      expect(feed.text).toContain(`url="${settings.publicBase}${media}"`);

      const apiCheck = (
        endpoint: string,
        input: Parameters<typeof jsonBody>[0]
      ) =>
        api.call(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: jsonBody(input),
        });

      const guidance = yield* api.call("/llms.txt");
      expect(guidance.status).toBe(200);
      expect(guidance.text).toContain("/mcp/public");
      expect(guidance.text).not.toContain(settings.ownerEmail);

      for (const path of [
        "/.well-known/mcp.json",
        "/.well-known/agent-card.json",
        "/.well-known/api-catalog",
        "/.well-known/ai-catalog.json",
        "/.well-known/agent-skills/index.json",
        "/openapi.json",
        "/tools.d.ts",
        "/llms-full.txt",
        "/reader.js",
        "/robots.txt",
        "/sitemap.md",
        "/index.json",
        "/index.md",
      ]) {
        const doc = yield* api.call(path);
        expect(doc.status, path).toBe(200);
        expect(doc.text, path).not.toContain(settings.ownerEmail);
        expect(doc.headers["x-ratcast-generation"]).toBe("1");
      }

      const schema = yield* api.call("/openapi.json");
      expect(schema.text).toContain('"/api/search"');
      expect(schema.text).not.toContain("Publish");
      const sitemap = yield* api.call("/sitemap.xml");
      expect(sitemap.text).toContain("/episodes/new</loc>");
      expect(sitemap.text).not.toContain("/search");

      const markdown = yield* api.call("/episodes/new", {
        headers: { accept: "application/json;q=0.3, text/markdown" },
      });

      expect(markdown.headers["content-type"]).toContain("text/markdown");
      expect(markdown.text).toBe((yield* api.call("/episodes/new.md")).text);
      const json = yield* api.call("/episodes/new.json");
      expect(json.text).toContain("new <clip>");
      expect(json.headers.vary).toBe("Accept");
      expect(
        (yield* api.call("/episodes/new.json", { method: "HEAD" })).bytes
      ).toBe(0);
      const find = yield* apiCheck("/api/search", { query: "clip" });
      expect(find.status, find.text).toBe(200);
      expect(find.text).toContain("/episodes/new");
      expect(
        (yield* apiCheck("/api/search", { query: "clip", limit: 999 })).status
      ).toBe(422);
      expect(
        (yield* apiCheck("/api/read", { path: "/episodes/draft" })).status
      ).toBe(422);
      expect(
        (yield* api.call("/search?q=clip")).headers["x-robots-tag"]
      ).toContain("noindex");

      const rpc = yield* apiCheck("/mcp/public", {
        id: 1,
        jsonrpc: "2.0",
        method: "tools/list",
      });

      expect(rpc.status, rpc.text).toBe(200);
      expect(rpc.text).toContain("backlinks");
      expect(rpc.text).not.toContain("put_draft");

      const called = yield* apiCheck("/mcp/public", {
        id: 2,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { name: "search", arguments: { query: "clip" } },
      });

      expect(called.text).toContain("/episodes/new");

      const answer = yield* apiCheck("/a2a", {
        id: 3,
        jsonrpc: "2.0",
        method: "message/send",
        params: {
          message: {
            role: "user",
            messageId: "test",
            parts: [{ kind: "text", text: "clip" }],
          },
        },
      });

      expect(answer.text).toContain("/episodes/new");

      const binding = {
        id: "new",
        guid: "ratcast:test:new",
        audio: `${settings.publicBase}/media/${slug}/episodes/new.mp3`,
        duration: 30,
        source: VideoSource.cases.Mux.make({
          playbackId: "publicPlayback123",
          uploadedAt: epoch,
        }),
      };

      const archive = {
        method: "PUT",
        body: jsonBody({
          slug,
          subject: "Recorded talks",
          videos: [binding],
          podcastGuid: settings.podcastGuid,
          episodes: [],
        }),
      } as const;

      expect((yield* api.call(`/admin/reader/${slug}`, archive)).status).toBe(
        401
      );

      const saved = yield* api.call(`/admin/reader/${slug}`, {
        ...archive,
        headers: auth,
      });

      expect(saved.status, saved.text).toBe(200);
      expect(saved.text).toContain("sha256");

      for (const visit of [1, 2]) {
        expect((yield* api.call("/")).text, String(visit)).toContain(
          " | Recorded talks</title>"
        );
      }

      const hosted = yield* api.call("/episodes/new");
      expect(hosted.text).toContain("VideoObject");
      expect(hosted.text).toContain(
        "https://stream.mux.com/publicPlayback123.m3u8"
      );
      expect(hosted.headers["content-security-policy"]).toContain(
        "https://*.mux.com"
      );
      const map = yield* api.call("/sitemap.xml");
      expect(map.text.split("<video:video>")).toHaveLength(2);
      expect(map.text).toContain("new &lt;clip&gt;");
      expect(map.text).toContain("time=12&amp;width=1280");

      const stale = yield* api.call(`/admin/reader/${slug}`, {
        method: "PUT",
        headers: auth,
        body: jsonBody({
          slug,
          podcastGuid: settings.podcastGuid,
          episodes: [],
          videos: [{ ...binding, duration: 85 }],
        }),
      });

      expect(stale.status).toBe(409);
      expect((yield* api.call("/episodes/new")).text).toEqual(hosted.text);
      expect((yield* api.call(`/shows/${slug}/feed.xml`)).text).toEqual(
        feed.text
      );

      const reset = yield* api.call(`/admin/reader/${slug}`, {
        method: "PUT",
        headers: auth,
        body: jsonBody({
          slug,
          podcastGuid: settings.podcastGuid,
          episodes: [],
        }),
      });

      expect(reset.status).toBe(200);
      expect((yield* api.call("/")).text).toBe(page.text);
      const one = yield* api.call("/episodes/new");
      expect(one.status).toBe(200);
      expect(one.text).toContain(
        'property="og:title" content="new &lt;clip&gt; |'
      );
      expect(one.text).not.toContain('id="old"');
      expect((yield* api.call("/episodes/draft")).status).toBe(404);
      expect((yield* api.call("/", { method: "POST" })).status).toBe(404);

      expect(
        (yield* api.command("UpdateShow", slug, "rename-draft", {
          settings: { ...settings, title: "Unpublished title" },
        })).status
      ).toBe(200);
      expect(
        (yield* api.upload(slug, "episodes/draft.mp3", "audio/mpeg", 2000, 30))
          .status
      ).toBe(201);
      expect(
        (yield* api.command("PutEpisode", slug, "put-draft", {
          episode: episodeFor("draft", 2000),
        })).status
      ).toBe(200);
      expect((yield* api.call("/")).text).toBe(page.text);
      expect((yield* api.call("/episodes/draft")).status).toBe(404);

      expect(
        (yield* apiCheck("/api/search", { query: "Unpublished title" })).text
      ).toContain('"total":0');
      expect((yield* api.call("/llms-full.txt")).text).not.toContain(
        "Unpublished title"
      );
      expect((yield* api.call("/episodes/draft.md")).status).toBe(404);
      const at = yield* Clock.currentTimeMillis;

      const flush = Effect.gen(function* readHits() {
        expect(
          (yield* api.call(`/__stats/flush/${at}/${slug}`, { headers: auth }))
            .status
        ).toBe(204);

        return yield* api.call("/__stats/files", { headers: auth });
      });

      expect((yield* flush).text).toBe("");
      expect(
        (yield* api.call(media, {
          headers: {
            "user-agent": "Overcast/3.0 (iOS podcast app)",
            "cf-connecting-ip": "192.0.2.45",
          },
        })).status
      ).toBe(200);

      const played = yield* waitFor(
        "audio request recorded",
        flush,
        ({ text }) => text.length > 0,
        10_000
      );

      expect(played.text).toContain('"kind":"audio"');
      expect(played.text).toContain('"episode":"new"');

      expect(
        (yield* api.command("Publish", slug, "publish-second", {
          releaseId: "second",
        })).status
      ).toBe(200);

      const next = yield* waitFor(
        "committed replacement",
        api.call("/"),
        ({ headers }) => headers["x-ratcast-generation"] === "2",
        20_000
      );

      expect(next.text).toContain("<h1>Unpublished title</h1>");
      expect(next.text).toContain('id="draft"');
    }).pipe(Effect.provideService(ConfigProvider.ConfigProvider, config)),
  90_000
);
