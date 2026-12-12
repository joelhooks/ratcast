import type { ReleasedEpisode, Snapshot } from "@ratcast/domain/Podcast/Values";
import { feedUrl, mediaUrl } from "@ratcast/feed/rss";
import * as Option from "effect/Option";

import type { Companion, CompanionEpisode } from "./data/Companion.ts";
import type { Entry, Library, Page, Recording, Section } from "./Types.ts";
import { resolveVideo } from "./Video.ts";

export { Companion } from "./data/Companion.ts";

type Manifest = typeof Snapshot.Type;

type Episode = typeof ReleasedEpisode.Type;

interface Row {
  readonly entry: Entry;
  readonly recording: Recording;
  readonly notes: CompanionEpisode | undefined;
  readonly summary: string;
  readonly guests: readonly Entry[];
  readonly interests: readonly Entry[];
  readonly references: readonly Entry[];
}

const releasedNotes = (
  episode: Episode,
  audio: string,
  notes: CompanionEpisode | undefined
) =>
  notes !== undefined &&
  notes.guid === episode.guid &&
  notes.audio === audio &&
  notes.chaptersKey === episode.chaptersKey &&
  (episode.transcripts ?? []).some(
    (t) => t.key === notes.vttKey && t.type === "text/vtt"
  ) &&
  (episode.persons ?? []).some(
    (p) => p.role === "guest" && p.name === notes.guest
  ) &&
  [notes.chapters, notes.transcript, notes.quotes].every((series) =>
    series.every((point) => point.start < episode.duration)
  )
    ? notes
    : undefined;

const recordingFor = (
  { slug, show }: Manifest,
  episode: Episode
): Recording => {
  const { id, title, duration, publishedAt, link, chaptersKey } = episode;
  const media = (key: string) => mediaUrl(show, slug, key);

  const base = {
    id,
    guid: episode.guid,
    title,
    publishedAt,
    duration,
    audio: media(episode.audioKey),
    transcripts: (episode.transcripts ?? []).map((t) => ({
      title: `${t.language} · ${t.type === "text/vtt" ? "WebVTT" : "SRT"}`,
      url: media(t.key),
    })),
  };

  const recorded = link === undefined ? base : { ...base, video: link };

  return chaptersKey ? { ...recorded, chapters: media(chaptersKey) } : recorded;
};

const nameOrder = (a: Entry, b: Entry) => a.title.localeCompare(b.title);

const unique = (entries: readonly Entry[]) =>
  [...new Map(entries.map((e) => [e.url, e])).values()].toSorted(nameOrder);

const section = (title: string, entries: readonly Entry[]): Section => ({
  title,
  entries,
});

const timed = (row: Row, title: string, start: number): Entry => ({
  title,
  episodeId: row.recording.id,
  start,
  url: `${row.entry.url}?t=${start}`,
});

const highlights = (row: Row) =>
  (row.notes?.quotes ?? []).map((q) => timed(row, q.text, q.start));

const related = (row: Row, rows: readonly Row[]) => {
  if (row.interests.length === 0) {
    return [];
  }

  const topics = new Set(row.interests.map((i) => i.url));

  return rows
    .flatMap((other) => {
      if (other === row) {
        return [];
      }

      const shared = other.interests.flatMap((i) =>
        topics.has(i.url) ? [i.title] : []
      );

      return shared.length > 0
        ? [
            {
              entry: { ...other.entry, text: shared.join(" · ") },
              count: shared.length,
            },
          ]
        : [];
    })
    .toSorted((a, b) => b.count - a.count)
    .slice(0, 3)
    .map((r) => r.entry);
};

const page = (
  origin: string,
  spec: Omit<Page, "url" | "recordings">,
  recordings: readonly Recording[] = []
): Page => ({
  ...spec,
  url: origin + spec.path,
  recordings,
  sections: spec.sections.filter((s) => s.entries.length > 0),
});

const episodePages = (origin: string, row: Row, rows: readonly Row[]) => {
  const { recording, notes, guests, interests, references } = row;
  const path = `/episodes/${recording.id}`;
  const transcriptPath = `${path}/transcript`;

  const transcript =
    recording.transcripts.length > 0
      ? [
          page(
            origin,
            {
              kind: "transcript",
              path: transcriptPath,
              title: `Transcript · ${recording.title}`,
              description: row.summary,
              sections: [
                section("Episode", [row.entry]),
                section(
                  "Passages",
                  (notes?.transcript ?? []).map((p) =>
                    timed(row, p.text, p.start)
                  )
                ),
                section("Download", recording.transcripts),
              ],
            },
            [recording]
          ),
        ]
      : [];

  return [
    page(
      origin,
      {
        kind: "episode",
        path,
        title: recording.title,
        description: row.summary,
        sections: [
          section("Guests", guests),
          section("Interests", interests),
          section("Highlights", highlights(row)),
          section(
            "Chapters",
            (notes?.chapters ?? []).map((c) => timed(row, c.title, c.start))
          ),
          section("References", references),
          section(
            "Transcript",
            transcript.map((t) => ({
              title: "Transcript",
              url: t.url,
              episodeId: recording.id,
            }))
          ),
          section("Related episodes", related(row, rows)),
        ],
      },
      [recording]
    ),
    ...transcript,
  ];
};

type Group = "guests" | "interests" | "references";

const entityLinks = (origin: string) => {
  const paths = new Map<string, string>();
  const used = new Set<string>();

  return (group: Group, title: string): Entry => {
    const key = `${group}/${title}`;
    const first = paths.get(key);

    if (first !== undefined) {
      return { title, url: first };
    }

    const stem =
      title
        .normalize("NFKD")
        .replaceAll(/\p{M}/gu, "")
        .toLowerCase()
        .replaceAll(/[^a-z0-9]+/gu, "-")
        .replaceAll(/^-|-$/gu, "") || "item";

    const base = `${origin}/${group}/${stem}`;
    let url = base;

    for (let i = 2; used.has(url); i += 1) {
      url = `${base}-${i}`;
    }

    paths.set(key, url);
    used.add(url);

    return { title, url };
  };
};

const guestSections = (guest: Entry, rows: readonly Row[]) => [
  section(
    "Episodes",
    rows.map((row) => ({ ...row.entry, text: row.summary }))
  ),
  section(
    "Highlights",
    rows.flatMap((row) =>
      row.notes?.guest === guest.title ? highlights(row) : []
    )
  ),
  section("Interests", unique(rows.flatMap((row) => row.interests))),
  section("References", unique(rows.flatMap((row) => row.references))),
];

const interestSections = (entry: Entry, rows: readonly Row[]) => {
  const mentions: Entry[] = [];
  const quotes: Entry[] = [];

  for (const row of rows) {
    const { notes } = row;
    const topic = notes?.interests.find((t) => t.title === entry.title);

    if (!(notes && topic)) {
      continue;
    }

    const chapter = notes.chapters.find((c) => c.start === topic.start);
    mentions.push({
      ...timed(row, notes.guest, topic.start),
      text: chapter?.title ?? row.entry.title,
    });

    const q = topic.quote === undefined ? undefined : notes.quotes[topic.quote];

    if (q) {
      quotes.push({ ...timed(row, q.text, q.start), text: notes.guest });
    }
  }

  return [
    section("Mentions", mentions),
    section("Highlights", quotes),
    section("Guests", unique(rows.flatMap((row) => row.guests))),
    section(
      "Related interests",
      unique(rows.flatMap((row) => row.interests)).filter(
        (i) => i.url !== entry.url
      )
    ),
    section("References", unique(rows.flatMap((row) => row.references))),
  ];
};

const referenceSections = (entry: Entry, rows: readonly Row[]) => {
  const sources: Entry[] = [];
  const mentions: Entry[] = [];

  for (const row of rows) {
    const ref = row.notes?.references.find((r) => r.title === entry.title);

    if (!ref) {
      continue;
    }

    sources.push({ title: ref.title, url: ref.url });
    mentions.push({
      ...timed(row, row.entry.title, ref.start),
      text: ref.context,
    });
  }

  return [
    section("Source", unique(sources)),
    section("Mentions", mentions),
    section("Guests", unique(rows.flatMap((row) => row.guests))),
    section("Interests", unique(rows.flatMap((row) => row.interests))),
  ];
};

const collectionPages = (
  origin: string,
  rows: readonly Row[],
  group: Group,
  kind: "guest" | "interest" | "reference",
  title: string
) => {
  const entries = unique(rows.flatMap((row) => row[group]));

  const links = new Map<string, Row[]>();

  for (const row of rows) {
    for (const entry of row[group]) {
      const list = links.get(entry.url);

      if (list) {
        list.push(row);
      } else {
        links.set(entry.url, [row]);
      }
    }
  }

  const entities = entries.map((entry) => {
    const matches = links.get(entry.url) ?? [];

    const path = entry.url.slice(origin.length);
    const description = group === "references" ? "" : (entry.text ?? "");

    const sections = () => {
      if (group === "guests") {
        return guestSections(entry, matches);
      }

      if (group === "interests") {
        return interestSections(entry, matches);
      }

      return referenceSections(entry, matches);
    };

    return page(origin, {
      path,
      kind,
      title: entry.title,
      description,
      sections: sections(),
    });
  });

  return [
    page(origin, {
      path: `/${group}`,
      kind: "index",
      title,
      description: "",
      sections: [section(title, entries)],
    }),
    ...entities,
  ];
};

export const makeLibrary = (
  snapshot: Manifest,
  companion?: typeof Companion.Type
): Library => {
  const { show, slug, generation } = snapshot;
  const origin = show.publicBase;
  const entity = entityLinks(origin);

  const matches =
    companion?.slug === slug && companion.podcastGuid === show.podcastGuid;

  const candidates = new Map(
    (matches ? companion.episodes : []).map((e) => [e.id, e])
  );

  const videos = new Map(
    (matches ? (companion.videos ?? []) : []).map((v) => [v.id, v])
  );

  const rows = snapshot.episodes
    .toSorted((a, b) => b.publishedAt - a.publishedAt)
    .map((episode): Row => {
      const media = recordingFor(snapshot, episode);

      const watch = resolveVideo(
        Option.fromUndefinedOr(videos.get(episode.id)),
        episode,
        media.audio,
        origin
      );

      const vtt = episode.transcripts?.find(
        (track) => track.type === "text/vtt"
      );

      const captions = vtt ? { captions: mediaUrl(show, slug, vtt.key) } : {};

      const recording = Option.isSome(watch)
        ? { ...media, watch: { ...watch.value, ...captions } }
        : media;

      const notes = releasedNotes(
        episode,
        recording.audio,
        candidates.get(episode.id)
      );

      const summary = notes?.summary ?? episode.notes;

      const guests = unique(
        (episode.persons ?? []).flatMap((p) => {
          if (p.role !== "guest") {
            return [];
          }

          const link = entity("guests", p.name);

          return [
            notes?.guest === p.name ? { ...link, text: notes.role } : link,
          ];
        })
      );

      const interests = (notes?.interests ?? []).map((t) => ({
        ...entity("interests", t.title),
        text: t.question,
      }));

      const references = (notes?.references ?? []).map((r) => ({
        ...entity("references", r.title),
        text: r.context,
      }));

      const entry = {
        title: episode.title,
        url: `${origin}/episodes/${episode.id}`,
        episodeId: episode.id,
        text: guests.map((g) => g.title).join(", ") || summary,
      };

      return {
        entry,
        recording:
          notes?.thumbnail === undefined
            ? recording
            : { ...recording, thumbnail: `${entry.url}/thumbnail.webp` },
        notes,
        summary,
        guests,
        interests,
        references,
      };
    });

  const base: Library = {
    slug,
    podcastGuid: show.podcastGuid,
    generation,
    origin,
    title: show.title,
    author: show.author,
    language: show.language,
    rss: feedUrl(show, slug),
    cover: mediaUrl(show, slug, show.coverKey),
    pages: [
      page(
        origin,
        {
          kind: "show",
          path: "/",
          title: show.title,
          description: show.description,
          sections: [
            section(
              "Episodes",
              rows.map((row) => row.entry)
            ),
          ],
        },
        rows.map((row) => row.recording)
      ),
      ...rows.flatMap((row) => episodePages(origin, row, rows)),
      ...collectionPages(origin, rows, "guests", "guest", "Guests"),
      ...collectionPages(origin, rows, "interests", "interest", "Interests"),
      ...collectionPages(origin, rows, "references", "reference", "References"),
      page(origin, {
        kind: "search",
        path: "/search",
        title: "Search",
        description: "",
        sections: [],
      }),
    ],
  };

  const library =
    matches && companion.subject !== undefined
      ? { ...base, subject: companion.subject }
      : base;

  const thumbnail = matches ? companion.thumbnail : undefined;

  return thumbnail?.coverKey === show.coverKey
    ? { ...library, thumbnail: thumbnail.data }
    : library;
};
