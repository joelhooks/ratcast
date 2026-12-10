// oxlint-disable no-comments/no-comments -- The MIT licence requires this notice in code lifted from Podstead.

/*
 * Adapted from Podstead src/render.ts (renderFeed, escape, renderCategories,
 * renderLock), https://github.com/wking-io/podstead at 1ec40e8a.
 *
 * MIT License
 *
 * Copyright (c) 2026 Podstead contributors
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

// oxlint-enable no-comments/no-comments -- End of the Podstead licence notice.
import * as DateTime from "effect/DateTime";

export interface FeedShow {
  readonly title: string;
  readonly description: string;
  readonly author: string;
  readonly ownerName: string;
  readonly ownerEmail: string;
  readonly language: string;
  readonly category: string;
  readonly subcategory: string | null;
  readonly explicit: boolean;
  readonly type: "episodic" | "serial";
  readonly coverKey: string;
  readonly podcastGuid: string;
  readonly publicBase: string;
}

export interface FeedEpisode {
  readonly id: string;
  readonly guid: string;
  readonly title: string;
  readonly notes: string;
  readonly audioKey: string;
  readonly chaptersKey?: string | null | undefined;
  readonly episodeNumber?: number | undefined;
  readonly season?: number | undefined;
  readonly link?: string | undefined;
  readonly transcripts?:
    | readonly {
        readonly key: string;
        readonly type: string;
        readonly language: string;
      }[]
    | undefined;
  readonly persons?:
    | readonly {
        readonly name: string;
        readonly role: "guest" | "host";
        readonly href?: string | undefined;
        readonly img?: string | undefined;
      }[]
    | undefined;
  readonly audioType: string;
  readonly length: number;
  readonly duration: number;
  readonly explicit: boolean;
  readonly type: "full" | "trailer" | "bonus";
  readonly publishedAt: number;
}

export interface FeedSnapshot {
  readonly slug: string;
  readonly generation: number;
  readonly dueAt: number;
  readonly show: FeedShow;
  readonly episodes: readonly FeedEpisode[];
}

const entities = new Map([
  ['"', "&quot;"],
  ["&", "&amp;"],
  ["'", "&apos;"],
  ["<", "&lt;"],
  [">", "&gt;"],
]);

export const escape = (value: string | number | boolean): string =>
  String(value).replaceAll(/[&<>"']/gu, (char) => entities.get(char) ?? char);

const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const months = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const pad = (value: number) => String(value).padStart(2, "0");

export const rfc822 = (epochMillis: number): string => {
  const parts = DateTime.toPartsUtc(DateTime.makeUnsafe(epochMillis));

  return `${days[parts.weekDay]}, ${pad(parts.day)} ${months[parts.month - 1]} ${parts.year} ${pad(parts.hour)}:${pad(parts.minute)}:${pad(parts.second)} GMT`;
};

const origin = (show: Pick<FeedShow, "publicBase">) =>
  show.publicBase.replace(/\/$/u, "");

export const feedUrl = (show: Pick<FeedShow, "publicBase">, slug: string) =>
  `${origin(show)}/shows/${slug}/feed.xml`;

export const mediaUrl = (show: FeedShow, slug: string, key: string) =>
  `${origin(show)}/media/${slug}/${key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/")}`;

const renderCategory = (show: FeedShow) =>
  show.subcategory === null
    ? `<itunes:category text="${escape(show.category)}"/>`
    : `<itunes:category text="${escape(show.category)}"><itunes:category text="${escape(show.subcategory)}"/></itunes:category>`;

const attr = (name: string, value: string | undefined) =>
  value === undefined ? "" : ` ${name}="${escape(value)}"`;

const renderExtras = (snapshot: FeedSnapshot, episode: FeedEpisode) => {
  const url = (key: string) =>
    escape(mediaUrl(snapshot.show, snapshot.slug, key));

  const tags: string[] = [];

  if (episode.link !== undefined) {
    tags.push(`<link>${escape(episode.link)}</link>`);
  }

  for (const { key, type, language } of episode.transcripts ?? []) {
    tags.push(
      `<podcast:transcript url="${url(key)}" type="${escape(type)}" language="${escape(language)}"/>`
    );
  }

  for (const { name, role, href, img } of episode.persons ?? []) {
    tags.push(
      `<podcast:person group="cast" role="${role}"${attr("href", href)}${attr("img", img)}>${escape(name)}</podcast:person>`
    );
  }

  if (episode.episodeNumber !== undefined) {
    tags.push(
      `<podcast:episode>${episode.episodeNumber}</podcast:episode><itunes:episode>${episode.episodeNumber}</itunes:episode>`
    );
  }

  if (episode.season !== undefined) {
    tags.push(
      `<podcast:season>${episode.season}</podcast:season><itunes:season>${episode.season}</itunes:season>`
    );
  }

  return tags.length === 0 ? "" : `\n${tags.join("\n")}`;
};

const renderItem = (snapshot: FeedSnapshot, episode: FeedEpisode) =>
  `<item><title>${escape(episode.title)}</title><description>${escape(episode.notes)}</description>
<guid isPermaLink="false">${escape(episode.guid)}</guid><pubDate>${rfc822(episode.publishedAt)}</pubDate>
<enclosure url="${escape(mediaUrl(snapshot.show, snapshot.slug, episode.audioKey))}" length="${episode.length}" type="${escape(episode.audioType)}"/>${episode.chaptersKey === undefined || episode.chaptersKey === null ? "" : `\n<podcast:chapters url="${escape(mediaUrl(snapshot.show, snapshot.slug, episode.chaptersKey))}" type="application/json+chapters"/>`}${renderExtras(snapshot, episode)}
<itunes:duration>${episode.duration}</itunes:duration><itunes:explicit>${episode.explicit}</itunes:explicit><itunes:episodeType>${episode.type}</itunes:episodeType></item>`;

export const renderFeed = (snapshot: FeedSnapshot): string => {
  const { show, slug } = snapshot;
  const self = feedUrl(show, slug);
  const image = mediaUrl(show, slug, show.coverKey);

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:podcast="https://podcastindex.org/namespace/1.0">
<channel><title>${escape(show.title)}</title><link>${escape(self)}</link><description>${escape(show.description)}</description>
<language>${escape(show.language)}</language><lastBuildDate>${rfc822(snapshot.dueAt)}</lastBuildDate><generator>Ratcast</generator>
<atom:link href="${escape(self)}" rel="self" type="application/rss+xml"/>
<podcast:guid>${escape(show.podcastGuid)}</podcast:guid><podcast:locked owner="${escape(show.ownerEmail)}">yes</podcast:locked>
<itunes:author>${escape(show.author)}</itunes:author><itunes:owner><itunes:name>${escape(show.ownerName)}</itunes:name><itunes:email>${escape(show.ownerEmail)}</itunes:email></itunes:owner>
<itunes:explicit>${show.explicit}</itunes:explicit><itunes:type>${show.type}</itunes:type>${renderCategory(show)}
<itunes:image href="${escape(image)}"/>
${snapshot.episodes.map((episode) => renderItem(snapshot, episode)).join("\n")}
</channel></rss>
`;
};
