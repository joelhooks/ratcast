import { it } from "@effect/vitest";
import { Snapshot } from "@ratcast/domain/Podcast/Values";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expect } from "vitest";

import { invoke } from "../src/Capabilities.ts";
import { Companion, makeLibrary } from "../src/Library.ts";
import { VideoSource } from "../src/Video.ts";
import type { VideoBinding } from "../src/Video.ts";

const publicBase = "https://audio.example.test";

const podcastGuid = "4aace6e5-b3bf-42b4-b368-6fc4ec7f58d2";

const guest = "Mira Kwon";

const episode = (id: string, publishedAt: number) => ({
  id,
  guid: `talks:${id}`,
  audioKey: `${id}/audio.mp3`,
  chaptersKey: `${id}/index.json`,
  transcripts: [{ type: "text/vtt", key: `${id}/words.vtt`, language: "en" }],
  title: `Conversation ${id}`,
  notes: "Original show notes",
  persons: [{ name: guest, role: "guest" }],
  publishedAt,
  duration: 60,
  audioType: "audio/mpeg",
  length: 6000,
  type: "full",
  explicit: false,
});

const snapshot = {
  slug: "talks",
  generation: 3,
  dueAt: 3000,
  show: {
    title: "Talks",
    description: "Short conversations",
    author: "Host",
    ownerName: "Operator",
    ownerEmail: ["operator", "example.test"].join(String.fromCodePoint(64)),
    language: "en",
    category: "Technology",
    subcategory: null,
    explicit: false,
    type: "episodic",
    coverKey: "art.jpg",
    coverType: "image/jpeg",
    podcastGuid,
    publicBase,
  },
  episodes: [episode("one", 1000), episode("two", 2000)],
};

const note = (id: string) => ({
  id,
  guid: `talks:${id}`,
  audio: `${publicBase}/media/talks/${id}/audio.mp3`,
  chaptersKey: `${id}/index.json`,
  vttKey: `${id}/words.vtt`,
  guest,
  role: "Illustrator",
  summary: `Drawing ${id}`,
  interests: [{ title: "Ink", question: "Which pen?", start: 10, quote: 0 }],
  references: [
    {
      title: "Sketch book",
      context: "On ink",
      start: 10,
      url: "https://example.test/ink",
    },
  ],
  chapters: [
    { start: 0, title: "Hello" },
    { start: 10, title: "Pens" },
  ],
  quotes: [{ start: 11.5, text: "A broad tip." }],
  transcript: [
    { start: 0, text: "Hi there." },
    { start: 10, text: "Try this. A broad tip." },
  ],
});

const collection = {
  slug: "talks",
  podcastGuid,
  episodes: [note("one"), note("two"), note("unreleased")],
};

const release = Schema.decodeUnknownSync(Snapshot);

const companion = Schema.decodeUnknownSync(Companion)(collection);

it("links only published guests, interests, references and timed text to the current recordings", () => {
  const library = makeLibrary(release(snapshot), companion);
  const page = (path: string) => library.pages.find((p) => p.path === path);

  const entries = (path: string, section: string) =>
    page(path)?.sections.find((s) => s.title === section)?.entries;

  expect(page("/")?.recordings.map((r) => r.id)).toEqual(["two", "one"]);
  expect(page("/episodes/one")?.description).toEqual("Drawing one");
  expect(page("/episodes/one")?.recordings).toHaveLength(1);
  expect(
    entries("/guests/mira-kwon", "Episodes")?.map((e) => e.episodeId)
  ).toEqual(["two", "one"]);
  expect(entries("/interests/ink", "Mentions")?.map((e) => e.url)).toEqual([
    `${publicBase}/episodes/two?t=10`,
    `${publicBase}/episodes/one?t=10`,
  ]);
  expect(
    entries("/references/sketch-book", "Mentions")?.map((e) => e.episodeId)
  ).toEqual(["two", "one"]);
  expect(entries("/episodes/one", "Highlights")).toEqual([
    {
      episodeId: "one",
      title: "A broad tip.",
      start: 11.5,
      url: `${publicBase}/episodes/one?t=11.5`,
    },
  ]);
  expect(
    entries("/episodes/one/transcript", "Passages")?.map((e) => e.start)
  ).toEqual([0, 10]);
  expect(
    entries("/episodes/one", "Related episodes")?.map((e) => e.episodeId)
  ).toEqual(["two"]);
  expect(JSON.stringify(library)).not.toContain("unreleased");
  expect(JSON.stringify(library)).not.toContain(snapshot.show.ownerEmail);
  expect(new Set(library.pages.map((p) => p.url)).size).toBe(
    library.pages.length
  );
});

it("falls back to manifest data when any publication identity or track changes", () => {
  const one = episode("one", 1000);

  const onlyOne = { ...snapshot, episodes: [one] };

  for (const input of [
    { ...onlyOne, slug: "other" },
    {
      ...onlyOne,
      show: {
        ...snapshot.show,
        podcastGuid: "787252a6-a591-4732-9225-4808ef0c5e6a",
      },
    },
    {
      ...onlyOne,
      show: { ...snapshot.show, publicBase: "https://other.example.test" },
    },
    ...[
      { id: "other" },
      { guid: "replacement" },
      { audioKey: "one/edited.mp3" },
      { chaptersKey: "one/revised.json" },
      { transcripts: [] },
      {
        transcripts: [
          { type: "text/vtt", language: "en", key: "one/revised.vtt" },
        ],
      },
      {
        transcripts: [
          {
            type: "application/x-subrip",
            language: "en",
            key: "one/words.vtt",
          },
        ],
      },
      { persons: [] },
      { duration: 11 },
    ].map((patch) => ({ ...snapshot, episodes: [{ ...one, ...patch }] })),
  ]) {
    const manifest = release(input);
    expect(makeLibrary(manifest, companion)).toEqual(makeLibrary(manifest));
  }
});

it("keeps manifest-only episodes usable with distinct guest links and no companion", () => {
  const library = makeLibrary(
    release({
      ...snapshot,
      episodes: [
        {
          ...episode("new", 3000),
          transcripts: [],
          chaptersKey: null,
          persons: [
            { role: "guest", name: "Jo Li" },
            { role: "guest", name: "Jo-Li" },
            { role: "host", name: "Third" },
          ],
        },
      ],
    })
  );

  expect(library.pages.find((p) => p.kind === "episode")?.description).toEqual(
    "Original show notes"
  );
  expect(library.pages.some((p) => p.kind === "transcript")).toBe(false);
  expect(
    library.pages.flatMap((p) => (p.kind === "guest" ? [p.path] : []))
  ).toEqual(["/guests/jo-li", "/guests/jo-li-2"]);
  expect(library.rss).toEqual(`${publicBase}/shows/talks/feed.xml`);
});

it("rejects malformed or ambiguous editorial data before joining it", () => {
  const one = note("one");
  const accepts = Schema.is(Companion);

  expect(accepts({ ...collection, episodes: [one, one] })).toBe(false);

  for (const patch of [
    { transcript: [] },
    { transcript: one.transcript.toReversed() },
    { quotes: [{ start: 11, text: "Invented." }] },
    { chapters: [{ start: 12, title: "Later" }] },
    { interests: [{ title: "Ink", question: "Which?", start: 10, quote: 1 }] },
    {
      references: [
        { title: "Bad", url: "file:///tmp/test", context: "No", start: 10 },
      ],
    },
  ]) {
    expect(accepts({ ...collection, episodes: [{ ...one, ...patch }] })).toBe(
      false
    );
  }
});

it("only uses a small JPEG from the active show and current cover key", () => {
  const data =
    "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/wAALCAFAAUABAREA/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAA/AIyAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAf//Z";

  const thumbnail = { coverKey: "art.jpg", data };

  const enhanced = Schema.decodeUnknownSync(Companion)({
    ...collection,
    thumbnail,
  });

  const published = release(snapshot);
  const library = makeLibrary(published, enhanced);

  expect(library.cover).toBe(`${publicBase}/media/talks/art.jpg`);
  expect(library.thumbnail).toBe(data);
  expect(makeLibrary(published).thumbnail).toBeUndefined();
  expect(
    makeLibrary(release({ ...snapshot, slug: "another" }), enhanced).thumbnail
  ).toBeUndefined();
  expect(
    makeLibrary(
      release({ ...snapshot, show: { ...snapshot.show, coverKey: "new.jpg" } }),
      enhanced
    ).thumbnail
  ).toBeUndefined();

  for (const invalid of [
    "data:image/jpeg;base64,/9j/2Q==",
    data.replace("jpeg", "png"),
    data.slice(0, -8),
    data.replace("FAAUABARE", "FAAUIBARE"),
    "https://example.test/art.jpg",
  ]) {
    expect(
      Schema.is(Companion)({
        ...collection,
        thumbnail: { coverKey: "art.jpg", data: invalid },
      })
    ).toBe(false);
  }
});

it.effect(
  "a shared quote has one search hit per recording and leads back to its context",
  () =>
    Effect.gen(function* citation() {
      const lib = makeLibrary(release(snapshot), companion);
      const query = "What did Mira say about broad tip?";
      const results = yield* invoke(lib, "search", { query, limit: 1 });
      expect(results.next).toBe(1);
      const first = yield* Effect.fromNullishOr(results.hits[0]);
      expect(first).toMatchObject({
        path: "/episodes/two",
        episodeId: "two",
        start: 11.5,
      });

      const more = yield* invoke(lib, "search", {
        query,
        offset: results.next,
      });

      expect(new Set([first, ...more.hits].map((h) => h.url)).size).toBe(
        results.total
      );

      const context = yield* invoke(lib, "transcript", {
        episodeId: first.episodeId,
        start: first.start,
      });

      expect(context.hits[0]).toMatchObject({
        start: 10,
        text: "Try this. A broad tip.",
      });
      const sources = yield* invoke(lib, "backlinks", { path: first.path });
      expect(sources.hits.map((h) => h.path)).toContain("/interests/ink");
      const page = yield* invoke(lib, "read", { path: first.path });
      expect(page.hits[0]).toMatchObject({
        path: first.path,
        episodeId: first.episodeId,
      });
      const episodes = yield* invoke(lib, "listPages", { kind: "episode" });
      expect(episodes.hits.map((h) => h.episodeId)).toEqual(["two", "one"]);

      for (const args of [
        { episodeId: "unreleased" },
        { episodeId: "one", start: 60 },
        { episodeId: "one", extra: true },
      ]) {
        expect(yield* Effect.flip(invoke(lib, "transcript", args))).toContain(
          "extra" in args ? "Invalid input" : "Unknown published"
        );
      }
    })
);

it("exposes only a public URL for a matching episode portrait", () => {
  const thumbnail =
    "data:image/webp;base64,UklGRpIAAABXRUJQVlA4IIYAAAAwCwCdASrAAMAAPp1OpE4lpCOiIEgAsBOJaW7hdqlwH4AAAJ7Xoq4QZBDVUmu20XCDIIaqk122i4QZBDVUmu20XCDIIaqk122i4QZBDVUmu20XCDIIaqk122i4QZBDVUmugAD+/0ML//+mkeNI8aR9Jv//4hno9TGwXRFUWaOgCAAAAAAAAA==";

  const item = { ...note("one"), thumbnail };
  const input = { ...collection, episodes: [item] };
  const notes = Schema.decodeUnknownSync(Companion)(input);
  const library = makeLibrary(release(snapshot), notes);

  const recordings = library.pages.find(
    (page) => page.kind === "show"
  )?.recordings;

  expect(recordings?.map((r) => r.thumbnail)).toEqual([
    undefined,
    `${publicBase}/episodes/one/thumbnail.webp`,
  ]);
  expect(JSON.stringify(library)).not.toContain(thumbnail);

  const stale = release({
    ...snapshot,
    episodes: [{ ...episode("one", 1000), audioKey: "one/updated.mp3" }],
  });

  expect(JSON.stringify(makeLibrary(stale, notes))).not.toContain(
    "thumbnail.webp"
  );
  expect(
    Schema.is(Companion)({
      ...input,
      episodes: [{ ...item, thumbnail: thumbnail.slice(0, -8) }],
    })
  ).toBe(false);
});

it.effect(
  "video follows the reviewed enclosure, including audio-only shows without notes",
  () =>
    Effect.gen(function* videoProjection() {
      const source = VideoSource.cases.Mux.make({
        playbackId: "publicPlayback123",
        uploadedAt: 1000,
      });

      const binding = {
        id: "one",
        guid: "talks:one",
        audio: note("one").audio,
        duration: 59.8,
        source,
      };

      const attach = (videos: readonly (typeof VideoBinding.Type)[]) =>
        makeLibrary(release(snapshot), { ...collection, episodes: [], videos });

      const library = attach([binding]);
      const read = yield* invoke(library, "read", { path: "/episodes/one" });
      expect(read.hits.find((hit) => hit.kind === "stream")?.url).toBe(
        "https://stream.mux.com/publicPlayback123.m3u8"
      );
      expect(
        library.pages.find((p) => p.path === "/episodes/one")?.recordings[0]
          ?.watch?.captions
      ).toBe(`${publicBase}/media/talks/one/words.vtt`);

      for (const changes of [
        { guid: "old" },
        { duration: 90 },
        { audio: "other.mp3" },
      ]) {
        expect(
          JSON.stringify(attach([{ ...binding, ...changes }]))
        ).not.toContain("publicPlayback123");
      }

      const hls = VideoSource.cases.Hls.make({
        playback: `${publicBase}/video/one.m3u8`,
        poster: `${publicBase}/poster.jpg`,
        uploadedAt: 1000,
      });

      expect(JSON.stringify(attach([{ ...binding, source: hls }]))).toContain(
        "one.m3u8"
      );
      expect(
        JSON.stringify(
          attach([
            {
              ...binding,
              source: { ...hls, playback: "https://example.test/one.m3u8" },
            },
          ])
        )
      ).not.toContain("one.m3u8");
      expect(
        Schema.is(Companion)({ ...collection, videos: [binding, binding] })
      ).toBe(false);
      expect(
        Schema.is(Companion)({
          ...collection,
          videos: [
            { ...binding, source: { ...source, playbackId: "bad?token=1234" } },
          ],
        })
      ).toBe(false);
    })
);
