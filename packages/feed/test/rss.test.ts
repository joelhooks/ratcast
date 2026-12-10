// @effect-diagnostics-next-line nodeBuiltinImport:off -- Read checked-in XML fixtures without snapshot update behavior.
import { readFileSync } from "node:fs";

import { it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Schema from "effect/Schema";
import { expect } from "vitest";

import { escape, renderFeed, rfc822 } from "../src/rss.ts";
import type { FeedSnapshot } from "../src/rss.ts";

const snapshot: FeedSnapshot = {
  slug: "tone-show",
  generation: 1,
  dueAt: Date.UTC(2026, 11, 6, 17, 0, 0),
  show: {
    title: "Tone & <Show>",
    description: 'A "thirty" second tone.',
    author: "Ratcast",
    ownerName: "Ratcast Operator",
    ownerEmail: ["operator", "example.test"].join(String.fromCodePoint(64)),
    language: "en",
    category: "Technology",
    subcategory: null,
    explicit: false,
    type: "episodic",
    coverKey: "cover.png",
    podcastGuid: "8e7f3b5c-5d47-5c8e-9d2a-1f6e6e0b7a11",
    publicBase: "https://ratcast.example.test/",
  },
  episodes: [
    {
      id: "ep-1",
      guid: "tone-show-ep-1",
      title: "Episode one",
      notes: "A tone.",
      audioKey: "ep 1/audio.mp3",
      audioType: "audio/mpeg",
      length: 120_000,
      duration: 30,
      explicit: false,
      type: "full",
      publishedAt: Date.UTC(2026, 11, 6, 17, 0, 0),
    },
  ],
};

const golden = (name: string) =>
  readFileSync(
    new URL(`golden/${name}.xml`, import.meta.url),
    "utf-8"
  ).replaceAll("{{OWNER_EMAIL}}", snapshot.show.ownerEmail);

it("matches the original renderer from 1486878 byte-for-byte", () => {
  expect(renderFeed(snapshot)).toEqual(golden("legacy"));
});

it("renders the Podcasting 2.0 parity fixture", () => {
  const enhanced: FeedSnapshot = {
    ...snapshot,
    episodes: snapshot.episodes.map((episode) => ({
      ...episode,
      link: "https://video.example.test/?id=one&list=two",
      chaptersKey: "episode/chapters.json",
      transcripts: [
        {
          key: "episode/words.srt",
          type: "application/x-subrip",
          language: "en",
        },
        { key: "episode/words.vtt", type: "text/vtt", language: "en" },
      ],
      persons: [
        {
          name: "Guest & Friend",
          role: "guest",
          href: "https://guest.example.test/",
        },
        {
          name: "Host",
          role: "host",
          img: "https://host.example.test/avatar.png",
        },
      ],
      episodeNumber: 2,
      season: 1,
    })),
  };

  expect(renderFeed(enhanced)).toEqual(golden("parity"));
});

it("formats RFC 822 dates in UTC", () => {
  expect(rfc822(Date.UTC(2026, 11, 6, 17, 0, 5))).toBe(
    "Sun, 06 Dec 2026 17:00:05 GMT"
  );
});

it.prop(
  "formats every instant exactly as the platform's UTC string",
  {
    millis: Arbitrary.schema(
      Schema.Int.check(
        Schema.isBetween({ minimum: 0, maximum: 4_102_444_800_000 })
      )
    ),
  },
  ({ millis }) =>
    // @effect-diagnostics-next-line globalDate:off -- The platform's own UTC formatter is the independent oracle for this property.
    rfc822(millis) === new Date(millis).toUTCString()
);

it.prop(
  "escaping leaves no raw markup characters",
  { text: Arbitrary.schema(Schema.String) },
  ({ text }) => !/[<>"']|&(?!amp;|lt;|gt;|quot;|apos;)/u.test(escape(text))
);

it("renders the same bytes for the same snapshot, with absolute URLs and escaped text", () => {
  const xml = renderFeed(snapshot);

  expect(renderFeed(structuredClone(snapshot))).toBe(xml);
  expect(xml).toContain("<title>Tone &amp; &lt;Show&gt;</title>");
  expect(xml).toContain(
    '<enclosure url="https://ratcast.example.test/media/tone-show/ep%201/audio.mp3" length="120000" type="audio/mpeg"/>'
  );
  expect(xml).toContain(
    '<atom:link href="https://ratcast.example.test/shows/tone-show/feed.xml" rel="self" type="application/rss+xml"/>'
  );
  expect(xml).toContain(
    "<lastBuildDate>Sun, 06 Dec 2026 17:00:00 GMT</lastBuildDate>"
  );
});
