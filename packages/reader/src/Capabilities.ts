import { toCatalog } from "@rat-stack/capability/catalog";
import { defineContract, implement } from "@rat-stack/capability/define";
import type { InputSchema } from "@rat-stack/capability/define";
import { toHttpApi } from "@rat-stack/capability/to-http-api";
import { toRpc } from "@rat-stack/capability/to-rpc";
import { toToolkit } from "@rat-stack/capability/to-toolkit";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { Entry, Library, Page } from "./Types.ts";

export class Archive extends Context.Service<Archive, Library>()(
  "Ratcast/Archive"
) {}

export class ReadFailure extends Schema.TaggedError<
  ReadFailure,
  { readonly brand: unique symbol }
>()("ReadFailure", {
  tool: Schema.optionalKey(Schema.String),
  message: Schema.String,
}) {}

const point = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

const Hit = Schema.Struct({
  title: Schema.String,
  text: Schema.String,
  url: Schema.String,
  kind: Schema.String,
  path: Schema.optionalKey(Schema.String),
  start: Schema.optionalKey(point),
  episodeId: Schema.optionalKey(Schema.String),
});

export const Results = Schema.Struct({
  generation: Schema.Int,
  total: Schema.Int,
  offset: Schema.Int,
  next: Schema.NullOr(Schema.Int),
  hits: Schema.Array(Hit),
});

const paging = {
  offset: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 }))
  ),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))
  ),
};

const path = Schema.String.check(
  Schema.isPattern(/^\/(?:[\p{L}\p{N}_./%-]*)$/u),
  Schema.isMaxLength(1024)
);

const term = Schema.Trimmed.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(220)
);

const kind = Schema.optionalKey(
  Schema.Literals([
    "show",
    "episode",
    "transcript",
    "guest",
    "interest",
    "reference",
    "index",
  ])
);

const hit = (page: Page): typeof Hit.Type => {
  const entry = {
    kind: page.kind,
    path: page.path,
    url: page.url,
    title: page.title,
    text: page.description,
  };

  const [recording] = page.recordings;

  return (page.kind === "episode" || page.kind === "transcript") && recording
    ? { ...entry, episodeId: recording.id }
    : entry;
};

const details = (page: Page): readonly (typeof Hit.Type)[] => [
  hit(page),
  ...page.recordings.flatMap((r) => [
    {
      kind: "audio",
      title: r.title,
      url: r.audio,
      text: `Audio in seconds: ${r.duration}`,
      episodeId: r.id,
    },
    ...(r.watch === undefined
      ? []
      : [
          {
            kind: "stream",
            title: r.title,
            url: r.watch.playback,
            text: "Hosted video (HLS)",
            episodeId: r.id,
          },
        ]),
    ...(r.video === undefined
      ? []
      : [
          {
            kind: "video",
            title: r.title,
            url: r.video,
            text: "Watch",
            episodeId: r.id,
          },
        ]),
    ...r.transcripts.map((t) => ({
      ...t,
      kind: "captions",
      text: t.title,
      episodeId: r.id,
    })),
    ...(r.chapters === undefined
      ? []
      : [
          {
            kind: "chapters",
            url: r.chapters,
            title: r.title,
            text: "Chapter data",
            episodeId: r.id,
          },
        ]),
  ]),
  ...page.sections.flatMap((g) =>
    g.entries.map((e) => ({ ...e, kind: g.title, text: e.text ?? e.title }))
  ),
];

const words = (q: string) =>
  q
    .toLowerCase()
    .split(/[^\p{L}\p{N}+#]+/u)
    .filter(
      (w) =>
        w.length > 1 &&
        ![
          "the",
          "and",
          "what",
          "how",
          "with",
          "does",
          "about",
          "did",
          "say",
          "who",
          "are",
          "for",
          "was",
          "from",
          "that",
          "can",
          "you",
        ].includes(w)
    )
    .slice(0, 14);

const score = (s: string, q: string, terms: readonly string[]) => {
  const lower = s.toLowerCase();

  if (lower.includes(q)) {
    return 100;
  }

  if (
    q.includes("pull request") &&
    /\b(?:prs?|pull requests?)\b/u.test(lower)
  ) {
    return 92;
  }

  const tokens = new Set(lower.split(/[^\p{L}\p{N}+#]+/u));

  const count = terms.filter((t) =>
    t.length < 4 ? tokens.has(t) : lower.includes(t)
  ).length;

  return count > 0 && count >= terms.length * 0.65
    ? Math.round((66 * count) / terms.length)
    : 0;
};

export const searchHits = (
  library: Library,
  query: string,
  filter?: string
) => {
  const q = query.trim().toLowerCase();
  const terms = words(q);

  const guests = library.pages.filter(
    (p) => p.kind === "guest" && words(p.title).some((w) => terms.includes(w))
  );

  const mentioned = new Set(
    guests.flatMap((p) =>
      p.sections.flatMap((s) =>
        s.entries.flatMap((e) =>
          e.episodeId === undefined ? [] : [e.episodeId]
        )
      )
    )
  );

  const subject = terms.filter(
    (t) => !guests.some((p) => words(p.title).includes(t))
  );

  const found: { priority: number; value: typeof Hit.Type }[] = [];

  for (const page of library.pages) {
    if (
      page.kind === "search" ||
      (filter !== undefined && filter !== page.kind)
    ) {
      continue;
    }

    const label = page.title;
    const weight = score(label, q, terms);

    if (weight > 0 || score(page.description, q, terms) > 0) {
      found.push({ priority: weight ? weight + 6 : 40, value: hit(page) });
    }

    for (const group of page.sections) {
      if (!["Passages", "Highlights", "Chapters"].includes(group.title)) {
        continue;
      }

      for (const item of group.entries) {
        const named =
          item.episodeId !== undefined && mentioned.has(item.episodeId);

        const rank = score(
          item.title,
          q,
          named && subject.length ? subject : terms
        );

        if (rank > 0) {
          found.push({
            priority:
              rank + (group.title === "Highlights" ? 12 : 0) + (named ? 50 : 0),
            value: {
              ...item,
              path: new URL(item.url).pathname,
              kind: group.title,
              title: label,
              text: item.title,
            },
          });
        }
      }
    }
  }

  const seen = new Set<string>();

  return found
    .toSorted((a, b) => b.priority - a.priority)
    .flatMap(({ value }) => {
      if (seen.has(value.url)) {
        return [];
      }

      seen.add(value.url);

      return [value];
    });
};

export const searchPage = (
  library: Library,
  page: Page,
  query: string
): Page => {
  if (query === "") {
    return page;
  }

  const hits = searchHits(library, query);
  const entries: readonly Entry[] = hits.slice(0, 50);

  return {
    ...page,
    url: `${library.origin}/search?q=${encodeURIComponent(query)}`,
    path: `/search?q=${encodeURIComponent(query)}`,
    title: `Search · ${query}`,
    description:
      hits.length === 0
        ? "No matches found."
        : `${String(hits.length)} matches. Showing ${String(entries.length)}.`,
    sections: [{ title: "Matches", entries }],
  };
};

const byPath = (library: Library, route: string) =>
  library.pages.find((p) => p.path === route);

interface Window {
  readonly limit?: number;
  readonly offset?: number;
}

const paged = (
  library: Library,
  { offset = 0, limit = 10 }: Window,
  hits: readonly (typeof Hit.Type)[]
) => ({
  generation: library.generation,
  total: hits.length,
  offset,
  next: offset + limit < hits.length ? offset + limit : null,
  hits: hits.slice(offset, offset + limit),
});

const make = <const Name extends string, I extends InputSchema>(
  name: Name,
  description: string,
  input: I,
  run: (library: Library, input: I["Type"]) => typeof Results.Type | null
) => {
  const contract = defineContract(name, {
    input,
    description,
    output: Results,
    failure: ReadFailure,
    annotations: {
      readOnly: true,
      destructive: false,
      idempotent: true,
      openWorld: false,
    },
  });

  const action = implement(contract, (args) =>
    Archive.use((library) => {
      const out = run(library, args);

      return out === null
        ? Effect.fail(
            new ReadFailure({
              tool: name,
              message:
                "Unknown published path or episode. Call listPages to find a current path.",
            })
          )
        : Effect.succeed(out);
    })
  );

  const decode = Schema.decodeUnknownOption(input, {
    onExcessProperty: "error",
  });

  const call = (args: typeof Schema.Unknown.Type) =>
    Option.match(decode(args), {
      onNone: () =>
        Effect.fail(
          new ReadFailure({
            tool: name,
            message: `Invalid input for ${name}. See /openapi.json.`,
          })
        ),
      onSome: action.handler,
    });

  return { contract, action, call };
};

const list = make(
  "listPages",
  "List canonical published resources by kind. Pass the returned path to read or backlinks.",
  Schema.Struct({ ...paging, kind }),
  (lib, args) =>
    paged(
      lib,
      args,
      lib.pages
        .filter(
          (p) =>
            p.kind !== "search" &&
            (args.kind === undefined || args.kind === p.kind)
        )
        .map(hit)
    )
);

const search = make(
  "search",
  "Search released chapters, quotations, transcripts and wiki pages. Cite the returned timestamp URL.",
  Schema.Struct({ ...paging, kind, query: term }),
  (lib, args) => paged(lib, args, searchHits(lib, args.query, args.kind))
);

const read = make(
  "read",
  "Read one published wiki path, including recordings, references and linked moments. Use / for the show.",
  Schema.Struct({ ...paging, path }),
  (lib, args) => {
    const page = byPath(lib, args.path);

    return page === undefined ? null : paged(lib, args, details(page));
  }
);

const transcript = make(
  "transcript",
  "Read transcript passages for an episode ID, starting with the passage containing the specified time in seconds.",
  Schema.Struct({
    ...paging,
    episodeId: term,
    start: Schema.optionalKey(point),
  }),
  (lib, args) => {
    const page = byPath(lib, `/episodes/${args.episodeId}/transcript`);

    if (page === undefined) {
      return null;
    }

    const passages = details(page).filter((e) => e.kind === "Passages");
    const start = args.start ?? 0;

    if (start >= (page.recordings[0]?.duration ?? 0)) {
      return null;
    }

    const cut = Math.max(
      0,
      passages.findLastIndex((e) => (e.start ?? 0) <= start)
    );

    return paged(lib, args, passages.slice(cut));
  }
);

const backlinks = make(
  "backlinks",
  "Find published pages that cite a wiki path. Includes linked recording moments.",
  Schema.Struct({ ...paging, path }),
  (lib, args) => {
    const page = byPath(lib, args.path);

    if (page === undefined) {
      return null;
    }

    return paged(
      lib,
      args,
      lib.pages
        .filter(
          (p) =>
            p.path !== page.path &&
            p.sections.some((s) =>
              s.entries.some((e) => e.url.split("?")[0] === page.url)
            )
        )
        .map(hit)
    );
  }
);

export const readers = [list, search, read, transcript, backlinks] as const;

export const actions = [
  list.action,
  search.action,
  read.action,
  transcript.action,
  backlinks.action,
] as const;

export const readerCatalog = toCatalog(actions);

export const publicTools = readerCatalog.capabilities.map(
  ({ name, description, input }) => ({ name, description, inputSchema: input })
);

export const http = toHttpApi("RatcastReader", actions, { prefix: "/api" });

export const rpc = toRpc(actions);

export const toolkit = toToolkit(actions);

export const invoke = (
  lib: Library,
  name: string,
  input: typeof Schema.Unknown.Type
) => {
  const tool = readers.find((r) => r.contract.name === name);

  return tool
    ? tool.call(input).pipe(
        Effect.provideService(Archive, lib),
        Effect.mapError((e) => e.message)
      )
    : Effect.fail("Unknown public tool.");
};
