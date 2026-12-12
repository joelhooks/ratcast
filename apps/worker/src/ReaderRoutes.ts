import * as Cloudflare from "@alchemy.run/cloudflare";
import { Podcast } from "@ratcast/domain/Podcast/Podcast.aggregate";
import { ShowSlug } from "@ratcast/domain/Podcast/Podcast.id";
import {
  invoke,
  publicTools,
  ReadFailure,
  searchPage,
} from "@ratcast/reader/Capabilities";
import { Companion, makeLibrary } from "@ratcast/reader/Library";
import type { Library } from "@ratcast/reader/Types";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Response from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  alternate,
  discovery,
  discoveryPaths,
  indexable,
  json,
  markdown,
} from "./Discovery.ts";
import { sha256 } from "./Grants.ts";
import { feedCache } from "./Keys.ts";
import { posters } from "./Poster.ts";
import { PrivateObjects } from "./PrivateBucket.ts";
import { protocol } from "./PublicProtocols.ts";
import { ReaderCode } from "./ReaderCode.ts";
import { showPageConfig } from "./ShowPageConfig.ts";
import {
  ReaderVersion,
  saveDocument,
  staticReader,
  staticResponse,
} from "./StaticReader.ts";
import type { Documents } from "./StaticReader.ts";
import { pageScript } from "./WikiClient.ts";
import type { RenderConfig } from "./WikiReader.ts";
import { readerScript, renderHtml, renderMarkdown } from "./WikiReader.ts";

type Request = HttpServerRequest.HttpServerRequest;

const html = "text/html; charset=utf-8";

const absent = Response.text("Not found.", { status: 404 });

const imageResponse = (
  data: string | undefined,
  type: "image/jpeg" | "image/webp",
  generation: number,
  head: boolean
) => {
  if (data === undefined) {
    return absent;
  }

  const headers = {
    "content-type": type,
    "cache-control": feedCache,
    "x-ratcast-generation": String(generation),
    "x-content-type-options": "nosniff",
  };

  return head
    ? Response.empty({ status: 200, headers })
    : Response.uint8Array(
        Uint8Array.from(
          atob(data.slice(`data:${type};base64,`.length)),
          (c) => c.codePointAt(0) ?? 0
        ),
        { headers }
      );
};

const reject = (status: number, message: string) =>
  Response.jsonUnsafe(
    { error: message },
    { status, headers: { "cache-control": "no-store" } }
  );

const decode = Schema.decodeOption(Schema.fromJsonString(Companion), {
  onExcessProperty: "error",
});

const parse = Schema.decodeOption(Schema.fromJsonString(Schema.Json));

const readerKey = (slug: string) => `reader/${slug}/companion.json`;

const variant = /\.(?:json|md)$/u;

const routes = new Set([
  "/",
  "/index.md",
  "/index.json",
  "/search",
  "/guests",
  "/interests",
  "/references",
]);

const methods = new Set([
  "/mcp/public",
  "/a2a",
  "/api/execute",
  ...publicTools.map((t) => `/api/${t.name}`),
]);

export const isReaderPath = (path: string, method: string) => {
  if (method === "POST") {
    return methods.has(path);
  }

  if (method !== "HEAD" && method !== "GET") {
    return false;
  }

  return (
    discoveryPaths.has(path) ||
    path === "/reader.js" ||
    path === "/cover-320.jpg" ||
    routes.has(path) ||
    routes.has(path.replace(variant, "")) ||
    /^\/(?:episodes|guests|interests|references)\//u.test(path)
  );
};

const format = (path: string, header: string) => {
  if (path.endsWith(".json")) {
    return json;
  }

  if (path.endsWith(".md")) {
    return markdown;
  }

  const choices = header
    .toLowerCase()
    .split(",")
    .map((part) => {
      const [name, ...params] = part.trim().split(";");

      const q = Number(
        params
          .map((s) => s.trim())
          .find((s) => s.startsWith("q="))
          ?.slice(2) ?? "1"
      );

      return { name: name?.trim(), q };
    })
    .filter((c) => c.q > 0 && c.q <= 1)
    .toSorted((a, b) => b.q - a.q);

  for (const c of choices) {
    if (c.name === "text/markdown") {
      return markdown;
    }

    if (c.name === "application/json") {
      return json;
    }

    if (c.name === "text/html" || c.name === "*/*" || c.name === "text/*") {
      return html;
    }
  }

  return html;
};

const guideLinks =
  '</llms.txt>; rel="service-doc", </openapi.json>; rel="service-desc", </.well-known/api-catalog>; rel="api-catalog", </.well-known/ai-catalog.json>; rel="ai-catalog", </.well-known/mcp.json>; rel="service-desc", </.well-known/agent-card.json>; rel="service-desc", </.well-known/agent-skills/index.json>; rel="describedby"';

const scriptHash = (script: string) =>
  Effect.promise(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(script))
  ).pipe(
    Effect.map((bytes) => ` 'sha256-${Base64.encode(new Uint8Array(bytes))}'`)
  );

const content = (
  lib: Pick<Library, "generation">,
  head: boolean,
  type: string,
  body: string,
  links = guideLinks,
  noIndex = false,
  scriptSource = ""
) => {
  const baseHeaders = {
    "content-type": type,
    "cache-control": type === html ? `${feedCache}, no-transform` : feedCache,
    "x-ratcast-generation": String(lib.generation),
    vary: "Accept",
    link: links,
    "x-content-type-options": "nosniff",
    "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'self'${scriptSource}; connect-src 'self' https://*.mux.com https://*.muxed.dev https://*.muxed.io; worker-src 'self' blob:; media-src 'self' blob: http: https:; img-src 'self' data: http: https:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
  };

  const headers = noIndex
    ? { ...baseHeaders, "x-robots-tag": "noindex, follow" }
    : baseHeaders;

  return head
    ? Response.empty({ status: 200, headers })
    : Response.text(body, { headers });
};

const render = Effect.fn("Reader.render")(function* render(
  head: boolean,
  path: string,
  accept: string,
  queryText: string,
  library: Library,
  config: RenderConfig,
  hasReader: boolean
) {
  const route =
    path === "/index.md" || path === "/index.json"
      ? "/"
      : path.replace(variant, "");

  const base = library.pages.find((p) => p.path === route);

  if (base === undefined) {
    return absent;
  }

  const page =
    base.kind === "search"
      ? searchPage(library, base, queryText.trim().slice(0, 220))
      : base;

  const type = format(path, accept);
  const suffix = alternate(page);
  const query = page.kind === "search" ? new URL(page.url).search : "";

  const links = `${guideLinks}, <${page.url}>; rel="canonical", <${suffix}.md${
    query
  }>; rel="alternate"; type="text/markdown", <${suffix}.json${
    query
  }>; rel="alternate"; type="application/json"`;

  const body = Effect.gen(function* renderBody() {
    if (type === json) {
      return JSON.stringify({
        generation: library.generation,
        show: {
          title: library.title,
          slug: library.slug,
          hasReader,
          podcastGuid: library.podcastGuid,
          author: library.author,
          rss: library.rss,
          cover: library.cover,
        },
        ...page,
      });
    }

    if (type === markdown) {
      return renderMarkdown(library, page);
    }

    return yield* renderHtml(library, page, config);
  });

  return content(
    library,
    head,
    type,
    head ? "" : yield* body,
    links,
    type !== html || !indexable(base),
    type === html ? yield* scriptHash(pageScript(page)) : ""
  );
});

export const documentKey = (path: string, accept: string) => {
  if (
    discoveryPaths.has(path) ||
    path === "/reader.js" ||
    path === "/cover-320.jpg" ||
    path.endsWith("/thumbnail.webp")
  ) {
    return path;
  }

  const type = format(path, accept);
  const base = path === "/" ? "/index" : path.replace(variant, "");

  return type === html ? path : base + (type === json ? ".json" : ".md");
};

const inlinePortraits = (
  lib: Library,
  notes: typeof Companion.Type | undefined
) => {
  const portraits = new Map<string, string>();
  const rows = lib.pages.find((page) => page.kind === "show")?.recordings ?? [];
  let remaining = 65_536;

  for (const record of rows) {
    if (
      record.thumbnail !== `${lib.origin}/episodes/${record.id}/thumbnail.webp`
    ) {
      continue;
    }

    const data = notes?.episodes.find(
      (item) => item.id === record.id
    )?.thumbnail;

    if (data !== undefined && data.length <= remaining) {
      portraits.set(record.thumbnail, data);
      remaining -= data.length;
    }
  }

  return portraits;
};

export const buildDocuments = Effect.fn("Reader.buildDocuments")(
  function* buildDocuments(
    lib: Library,
    notes: typeof Companion.Type | undefined,
    config: RenderConfig,
    code: boolean
  ) {
    const files: Record<string, Documents[string]> = {};
    const assets = { ...config, portraits: inlinePortraits(lib, notes) };

    const image = (
      path: string,
      data: string | undefined,
      type: "image/jpeg" | "image/webp"
    ) => {
      if (data !== undefined) {
        const response = imageResponse(data, type, lib.generation, true);
        files[path] = {
          headers: { ...response.headers },
          body: data.slice(data.indexOf(",") + 1),
        };
      }
    };

    image("/cover-320.jpg", lib.thumbnail, "image/jpeg");
    files["/reader.js"] = yield* saveDocument(
      content(lib, false, "text/javascript; charset=utf-8", readerScript)
    );

    for (const page of lib.pages) {
      if (page.kind === "search") {
        continue;
      }

      const [record] = page.recordings;

      if (
        page.kind === "episode" &&
        record?.thumbnail === `${lib.origin + page.path}/thumbnail.webp`
      ) {
        image(
          `${page.path}/thumbnail.webp`,
          notes?.episodes.find((e) => e.id === record.id)?.thumbnail,
          "image/webp"
        );
      }

      for (const accept of [html, json, markdown]) {
        const mime = accept.split(";")[0] ?? "";

        const response = yield* render(
          false,
          page.path,
          mime,
          "",
          lib,
          assets,
          notes !== undefined
        );

        files[documentKey(page.path, mime)] = yield* saveDocument(response);
      }
    }

    for (const path of discoveryPaths) {
      const doc = yield* discovery(lib, path, code);
      files[path] = yield* saveDocument(
        content(lib, false, doc.type, doc.body)
      );
    }

    return files;
  }
);

const requestQuery = (url: URL) => url.searchParams.get("q") ?? "";

const limitedText = (request: Request, max: number) =>
  Effect.gen(function* body() {
    let size = 0;

    const result = yield* request.stream.pipe(
      Stream.takeUntil((chunk) => {
        size += chunk.length;

        return size > max;
      }),
      Stream.runCollect,
      Effect.option
    );

    if (size > max || Option.isNone(result)) {
      return Option.none<string>();
    }

    const bytes = new Uint8Array(size);
    let pos = 0;

    for (const chunk of result.value) {
      bytes.set(chunk, pos);
      pos += chunk.length;
    }

    return yield* Effect.try(() =>
      new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    ).pipe(Effect.option);
  });

export const ReaderRoutes = Effect.gen(function* readerRoutes() {
  const home = yield* showPageConfig.pipe(
    Effect.catch(() =>
      Effect.logWarning(
        "Invalid Ratcast show page config; page disabled."
      ).pipe(Effect.as(Option.none()))
    )
  );

  const podcasts = yield* Podcast;
  const { bucket } = yield* PrivateObjects;
  const code = yield* ReaderCode;

  const version = yield* ReaderVersion;

  const snapshot =
    version !== undefined && Option.isSome(home)
      ? staticReader(bucket, home.value.homeShow, version)
      : undefined;

  const refresh = Effect.fn("Reader.refresh")(
    function* refresh() {
      if (Option.isNone(home) || !snapshot) {
        return;
      }

      const config = { ...home.value, revision: version };
      const slug = config.homeShow;
      const { manifest, live } = yield* podcasts.get(slug);

      if (manifest === null || live === 0 || manifest.generation !== live) {
        return;
      }

      const key = readerKey(slug);
      const current = yield* Effect.tryPromise(() => bucket.head(key));
      const revision = `${String(live)}-${current?.etag ?? "plain"}`;
      yield* snapshot.publish(
        revision,
        Effect.gen(function* build() {
          const source = current
            ? yield* Effect.promise(() => bucket.get(key))
            : null;

          const notes =
            source && source.etag === current?.etag
              ? Option.getOrUndefined(
                  decode(yield* Effect.promise(() => source.text()))
                )
              : undefined;

          if (current && !notes) {
            return yield* Effect.die("Reader inputs changed during build");
          }

          const library = makeLibrary(manifest, notes);

          return yield* buildDocuments(
            library,
            notes,
            { ...config, posters: yield* posters(library) },
            code !== undefined
          );
        })
      );
    },
    Effect.catchCause((cause) =>
      Effect.logError("Static reader refresh failed", cause)
    )
  );

  const upload = Effect.fn("Ratcast.uploadReader")(function* upload(
    request: Request,
    slug: string
  ) {
    if (
      !Schema.is(ShowSlug)(slug) ||
      Option.isNone(home) ||
      home.value.homeShow !== slug
    ) {
      return absent;
    }

    const text = yield* limitedText(request, 4 * 1024 * 1024);

    if (Option.isNone(text)) {
      return reject(413, "Expected UTF-8 reader JSON up to 4 MiB.");
    }

    const result = decode(text.value);

    if (Option.isNone(result) || result.value.slug !== slug) {
      return reject(400, "Expected a validated reader file for this show.");
    }

    const { manifest, live } = yield* podcasts.get(slug);

    if (manifest === null || live === 0 || manifest.generation !== live) {
      return absent;
    }

    const data = result.value;
    const lib = makeLibrary(manifest, data);

    const attached = new Set(
      lib.pages
        .filter(
          (p) =>
            p.kind === "episode" &&
            p.sections.some((s) => s.title === "Chapters")
        )
        .map((p) => p.recordings[0]?.id)
    );

    if (
      data.podcastGuid !== manifest.show.podcastGuid ||
      data.episodes.some((e) => !attached.has(e.id)) ||
      (data.videos ?? []).some(
        (v) =>
          !lib.pages.some(
            (p) =>
              p.kind === "episode" &&
              p.recordings.some((r) => r.id === v.id && r.watch !== undefined)
          )
      )
    ) {
      return reject(
        409,
        "Reader metadata does not match the current recordings, video durations, guests or caption files."
      );
    }

    const digest = yield* sha256(text.value);
    yield* Effect.promise(() =>
      bucket.put(readerKey(slug), text.value, {
        customMetadata: { sha256: digest },
      })
    );

    yield* Cloudflare.waitUntil(refresh());

    return Response.jsonUnsafe(
      { sha256: digest },
      { headers: { "cache-control": "no-store" } }
    );
  });

  let cached:
    | { readonly etag: string; readonly data: typeof Companion.Type }
    | undefined;

  const readNotes = (slug: string) => {
    const previous = cached;

    return Effect.tryPromise(() =>
      previous === undefined
        ? bucket.get(readerKey(slug))
        : bucket.get(readerKey(slug), {
            onlyIf: { etagDoesNotMatch: previous.etag },
          })
    ).pipe(
      Effect.flatMap((file) => {
        if (file === null) {
          return Effect.succeed(null);
        }

        if (!("body" in file)) {
          return Effect.succeed(
            previous?.etag === file.etag ? previous.data : undefined
          );
        }

        return Effect.tryPromise(() => file.text()).pipe(
          Effect.map(decode),
          Effect.map(Option.getOrUndefined),
          Effect.tap((data) =>
            Effect.sync(() => {
              cached =
                data === undefined ? undefined : { etag: file.etag, data };
            })
          )
        );
      }),
      Effect.catchTag("UnknownError", () =>
        Effect.logWarning("Reader metadata unavailable").pipe(Effect.as(null))
      )
    );
  };

  const post = Effect.fn("Ratcast.publicTool")(function* post(
    request: Request,
    lib: Library,
    path: string
  ) {
    const { origin } = lib;

    if (
      request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !==
      "application/json"
    ) {
      return reject(415, "Expected application/json.");
    }

    const raw = yield* limitedText(request, 64 * 1024);

    if (Option.isNone(raw)) {
      return reject(413, "Expected a UTF-8 body up to 64 KiB.");
    }

    const body = parse(raw.value);

    if (Option.isNone(body)) {
      return reject(400, "Invalid JSON.");
    }

    const call = (name: string, input: typeof Schema.Unknown.Type) =>
      name === "execute" && code !== undefined
        ? code.call(lib, input, request.headers["cf-connecting-ip"])
        : invoke(lib, name, input);

    if (path === "/mcp/public" || path === "/a2a") {
      const tools =
        code === undefined ? publicTools : [...publicTools, code.tool];

      return yield* protocol(
        {
          tools,
          title: lib.title,
          origin,
          call,
          resources: lib.pages
            .filter((p) => p.kind !== "search")
            .map((p) => ({
              name: p.title,
              uri: `${origin + alternate(p)}.md`,
              read: () => renderMarkdown(lib, p),
            })),
        },
        path,
        body.value,
        request.headers
      );
    }

    if (path === "/api/execute" && code === undefined) {
      return absent;
    }

    return yield* call(path.slice(5), body.value).pipe(
      Effect.match({
        onFailure: (message) =>
          Response.jsonUnsafe(
            Schema.encodeSync(ReadFailure)(
              new ReadFailure({ tool: path.slice(5), message })
            ),
            { status: 422, headers: { "cache-control": "no-store" } }
          ),
        onSuccess: (value) =>
          Response.jsonUnsafe(value, {
            headers: {
              "cache-control": "no-store",
              "x-ratcast-generation": String(lib.generation),
            },
          }),
      })
    );
  });

  const lookup = Effect.fn("Reader.lookup")(function* lookup(
    request: Request,
    path: string,
    accept: string
  ) {
    if (
      !snapshot ||
      request.method === "POST" ||
      path.replace(variant, "") === "/search"
    ) {
      return null;
    }

    const files = yield* snapshot.read();

    return (
      files &&
      staticResponse(
        files,
        documentKey(path, accept),
        request.method === "HEAD",
        (request.headers["accept-encoding"] ?? "").includes("gzip")
      )
    );
  });

  const serve = Effect.fn("Ratcast.reader")(function* serve(
    request: Request,
    path: string,
    url: URL
  ) {
    if (Option.isNone(home)) {
      return absent;
    }

    const accept = request.headers.accept ?? "";
    const head = request.method === "HEAD";

    const hit = yield* lookup(request, path, accept);

    if (hit) {
      return hit;
    }

    const { homeShow } = home.value;
    const { manifest, live } = yield* podcasts.get(homeShow);

    if (manifest === null || live === 0 || live !== manifest.generation) {
      return absent;
    }

    const origin = manifest.show.publicBase;

    if (
      request.method === "POST" &&
      request.headers.origin !== undefined &&
      request.headers.origin !== origin
    ) {
      return reject(403, "Origin refused.");
    }

    if (path === "/reader.js") {
      return content(
        manifest,
        head,
        "text/javascript; charset=utf-8",
        readerScript
      );
    }

    const companion = yield* readNotes(homeShow);
    const lib = makeLibrary(manifest, companion ?? undefined);

    if (path === "/cover-320.jpg") {
      return imageResponse(lib.thumbnail, "image/jpeg", live, head);
    }

    if (path.endsWith("/thumbnail.webp")) {
      const recording = lib.pages.find(
        (p) =>
          p.kind === "episode" && p.recordings[0]?.thumbnail === origin + path
      )?.recordings[0];

      const portrait = companion?.episodes.find(
        (e) => e.id === recording?.id
      )?.thumbnail;

      return imageResponse(portrait, "image/webp", live, head);
    }

    if (discoveryPaths.has(path)) {
      const doc = yield* discovery(lib, path, code !== undefined);

      return content(lib, head, doc.type, doc.body);
    }

    if (request.method !== "POST") {
      return yield* render(
        head,
        path,
        accept,
        requestQuery(url),
        lib,
        { ...home.value, revision: version },
        companion !== null && companion !== undefined
      );
    }

    return yield* post(request, lib, path);
  });

  return { serve, upload, refresh };
});
