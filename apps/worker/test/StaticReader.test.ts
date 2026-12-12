import { expect, it } from "@effect/vitest";
import { ShowSlug } from "@ratcast/domain/Podcast/Podcast.id";
import type { Library } from "@ratcast/reader/Types";
import * as Effect from "effect/Effect";
import * as Response from "effect/http/HttpServerResponse";

import { buildDocuments, documentKey } from "../src/ReaderRoutes.ts";
import { deserialize, serialize, staticResponse } from "../src/StaticReader.ts";

const origin = "https://radio.example.test";

const title = "A static show";

const library: Library = {
  title,
  author: "Host",
  generation: 8,
  cover: `${origin}/cover.jpg`,
  thumbnail: "data:image/jpeg;base64,AQID",
  rss: `${origin}/feed.xml`,
  origin,
  language: "en",
  pages: [
    {
      title,
      path: "/",
      url: `${origin}/`,
      description: "The latest episode",
      kind: "show",
      recordings: [],
      sections: [],
    },
    {
      title: "Search",
      path: "/search",
      url: `${origin}/search`,
      description: "",
      kind: "search",
      recordings: [],
      sections: [],
    },
  ],
};

it.effect(
  "one compressed snapshot keeps negotiated formats, headers, discovery and images together",
  () =>
    Effect.gen(function* roundtrip() {
      const files = yield* buildDocuments(
        library,
        undefined,
        { homeShow: ShowSlug.make("radio") },
        false
      );

      const restored = yield* deserialize(yield* serialize(files));

      expect(restored).toEqual(files);
      expect(files["/search"]).toBeUndefined();
      expect(files["/sitemap.xml"]?.body).toContain(origin);
      expect(files["/reader.js"]?.body).toContain("registerTool");
      expect(files["/"]?.body).toContain("<h1>A static show</h1>");
      expect(files["/"]?.body).not.toContain("reader-state");
      expect(files[documentKey("/", "text/markdown")]?.body).toBe(
        files["/index.md"]?.body
      );
      expect(files[documentKey("/", "application/json")]?.body).toContain(
        '"generation":8'
      );
      expect(
        documentKey("/episodes/one", "application/json;q=0.1, text/markdown")
      ).toBe("/episodes/one.md");
      expect(documentKey("/episodes/one.json", "text/html")).toBe(
        "/episodes/one.json"
      );
      expect(documentKey("/sitemap.xml", "application/json")).toBe(
        "/sitemap.xml"
      );
      expect(staticResponse(files, "/missing", false, false)).toBeUndefined();

      const head = staticResponse(files, "/", true, true);
      expect(head?.headers).toMatchObject({
        "x-ratcast-generation": "8",
        "content-encoding": "gzip",
        vary: "Accept, Accept-Encoding",
      });
      expect(head?.body).toEqual(Response.empty().body);
      const cover = staticResponse(files, "/cover-320.jpg", false, true);
      expect(cover?.headers["content-type"]).toBe("image/jpeg");
      expect(cover?.body).toEqual(
        Response.uint8Array(new Uint8Array([1, 2, 3]), {
          contentType: "image/jpeg",
        }).body
      );
    })
);
