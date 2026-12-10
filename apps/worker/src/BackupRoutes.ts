import type * as Cloudflare from "@alchemy.run/cloudflare";
import { Podcast } from "@ratcast/domain/Podcast/Podcast.aggregate";
import { ShowSlug } from "@ratcast/domain/Podcast/Podcast.id";
import { PodcastState } from "@ratcast/domain/Podcast/PodcastState";
import { RestoreShow } from "@ratcast/domain/Podcast/RestoreShow.command";
import { MediaKey } from "@ratcast/domain/Podcast/Values";
import { renderFeed } from "@ratcast/feed/rss";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { SaxesParser } from "saxes";

import {
  feedContentType,
  feedObjectKey,
  immutableCache,
  mediaObjectKey,
} from "./Keys.ts";
import { PrivateObjects } from "./PrivateBucket.ts";
import { notFound } from "./PublicRoutes.ts";
import { feedRecord } from "./R2ReleaseObjects.ts";

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const encoder = new TextEncoder();

const maxFeedBytes = 10 * 1024 * 1024;

const parsesRss = (bytes: Uint8Array) => {
  try {
    const parser = new SaxesParser({ xmlns: true });
    let depth = 0;
    let rss = false;
    let channel = false;
    parser.on("doctype", () => {
      throw new Error("RSS must not contain a DTD.");
    });
    parser.on("opentag", (tag) => {
      if (depth === 0) {
        rss = tag.name === "rss";
      }

      if (depth === 1 && tag.name === "channel") {
        channel = true;
      }

      depth += 1;
    });
    parser.on("closetag", () => {
      depth -= 1;
    });
    parser.write(decoder.decode(bytes)).close();

    return rss && channel;
  } catch {
    return false;
  }
};

const isSlug = Schema.is(ShowSlug);

const isMediaKey = Schema.is(MediaKey);

const fail = (message: string, status = 400) =>
  HttpServerResponse.text(message, { status });

const stateSchema = Schema.Struct({ state: PodcastState });

const sha256 = (bytes: Uint8Array<ArrayBuffer>) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", bytes)).pipe(
    Effect.map((digest) => Hex.encode(new Uint8Array(digest)))
  );

const privateObjectResponse = (object: Cloudflare.R2.ObjectBody | null) => {
  if (object === null) {
    return notFound;
  }

  const headers = new Headers({
    "content-type":
      object.httpMetadata?.contentType ?? "application/octet-stream",
    "cache-control": "no-store",
  });

  if (object.customMetadata?.duration !== undefined) {
    headers.set("x-ratcast-duration", object.customMetadata.duration);
  }

  return object.readable === undefined
    ? HttpServerResponse.stream(object.body, {
        contentLength: object.size,
        headers,
      })
    : HttpServerResponse.raw(object.readable, { headers });
};

const referencedMedia = (state: typeof PodcastState.Type) => {
  const snapshots = [
    state.manifest,
    ...state.releases.map(({ snapshot }) => snapshot),
    ...(state.preparations ?? []).map(({ snapshot }) => snapshot),
  ].filter((snapshot) => snapshot !== null);

  const episodes = [
    ...state.episodes,
    ...snapshots.flatMap(({ episodes: rows }) => rows),
  ];

  return new Set([
    ...(state.settings === null ? [] : [state.settings.coverKey]),
    ...snapshots.map(({ show }) => show.coverKey),
    ...episodes.flatMap((episode) => [
      episode.audioKey,
      ...(episode.chaptersKey === null || episode.chaptersKey === undefined
        ? []
        : [episode.chaptersKey]),
      ...(episode.transcripts ?? []).map(({ key }) => key),
    ]),
  ]);
};

const committed = (state: typeof PodcastState.Type) =>
  state.releases.filter(({ status }) => status === "committed");

const isQuiescent = (
  state: typeof PodcastState.Type,
  slug: typeof ShowSlug.Type
) =>
  state.settings !== null &&
  !state.releases.some(({ status }) => status === "pending") &&
  !state.schedules.some(({ outcome }) => outcome === "waiting") &&
  ![...state.releases, ...(state.preparations ?? [])].some(
    ({ snapshot }) => snapshot !== null && snapshot.slug !== slug
  ) &&
  state.manifest?.slug === (state.live === 0 ? undefined : slug) &&
  (committed(state).at(-1)?.generation ?? 0) === state.live &&
  (state.manifest?.generation ?? 0) === state.live;

export const BackupRoutes = Effect.gen(function* makeBackupRoutes() {
  const podcasts = yield* Podcast;
  const { bucket, client } = yield* PrivateObjects;

  const feed = Effect.fn("Ratcast.backupFeed")(function* feed(
    request: HttpServerRequest.HttpServerRequest,
    slug: typeof ShowSlug.Type,
    generation: number
  ) {
    const key = feedObjectKey(slug, generation);

    if (request.method === "GET") {
      const state = yield* podcasts.get(slug);

      if (
        !committed(state).some((release) => release.generation === generation)
      ) {
        return notFound;
      }

      return privateObjectResponse(yield* client.get(key).pipe(Effect.orDie));
    }

    if (request.method !== "PUT") {
      return notFound;
    }

    if ((yield* podcasts.get(slug)).settings !== null) {
      return fail("Restore requires an empty show.", 409);
    }

    const length = Number(request.headers["content-length"]);

    if (!Number.isSafeInteger(length) || length <= 0 || length > maxFeedBytes) {
      return fail("Expected a feed body no larger than 10 MiB.");
    }

    const bytes = new Uint8Array(yield* request.arrayBuffer);
    const digest = yield* sha256(bytes);
    const existing = yield* Effect.promise(() => bucket.head(key));

    if (existing !== null) {
      return existing.customMetadata?.sha256 === digest
        ? HttpServerResponse.empty({ status: 204 })
        : fail("A different feed occupies this generation.", 409);
    }

    const written = yield* Effect.promise(() =>
      bucket.put(key, bytes, {
        onlyIf: { etagDoesNotMatch: "*" },
        httpMetadata: {
          contentType: feedContentType,
          cacheControl: immutableCache,
        },
        customMetadata: feedRecord(generation, digest, bytes.byteLength),
      })
    );

    return written === null
      ? fail(
          "A concurrent restore wrote this generation; retry to verify it.",
          409
        )
      : HttpServerResponse.empty({ status: 204 });
  });

  const restore = Effect.fn("Ratcast.restoreShow")(function* restore(
    request: HttpServerRequest.HttpServerRequest,
    slug: typeof ShowSlug.Type
  ) {
    if ((yield* podcasts.get(slug)).settings !== null) {
      return fail("Restore requires an empty show.", 409);
    }

    const decoded = yield* request.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(stateSchema)),
      Effect.result
    );

    if (Result.isFailure(decoded)) {
      return fail("Invalid show backup.");
    }

    const { state } = decoded.success;

    if (!isQuiescent(state, slug)) {
      return fail(
        "Backup does not describe a quiescent show with coherent release generations."
      );
    }

    for (const key of referencedMedia(state)) {
      if (
        (yield* Effect.promise(() =>
          bucket.head(mediaObjectKey(slug, key))
        )) === null
      ) {
        return fail(`Restore is missing media ${key}.`);
      }
    }

    for (const { generation } of committed(state)) {
      const stored = yield* Effect.promise(() =>
        bucket.get(feedObjectKey(slug, generation))
      );

      if (stored === null) {
        return fail(`Restore is missing feed generation ${generation}.`);
      }

      if (stored.size > maxFeedBytes) {
        return fail(`Restore feed generation ${generation} exceeds 10 MiB.`);
      }

      const bytes = new Uint8Array(
        yield* Effect.promise(() => stored.arrayBuffer())
      );

      if (generation === state.live && state.manifest !== null) {
        const expected = encoder.encode(renderFeed(state.manifest));

        if (
          bytes.length !== expected.length ||
          !bytes.every((byte, index) => byte === expected[index])
        ) {
          return fail(
            `Restore feed generation ${generation} does not match its manifest.`
          );
        }
      } else if (!parsesRss(bytes)) {
        return fail(
          `Restore feed generation ${generation} is not valid RSS XML.`
        );
      }
    }

    return yield* podcasts.send(slug, new RestoreShow({ state })).pipe(
      Effect.as(HttpServerResponse.empty({ status: 204 })),
      Effect.catchTag("ShowExists", () =>
        Effect.succeed(fail("Restore requires an empty show.", 409))
      )
    );
  });

  const catalog = Effect.fn("Ratcast.backupCatalog")(function* catalog(
    slug: typeof ShowSlug.Type
  ) {
    const prefix = mediaObjectKey(slug, "");
    const keys: string[] = [];
    let cursor: string | undefined;

    do {
      const query = cursor === undefined ? { prefix } : { prefix, cursor };
      const page = yield* Effect.promise(() => bucket.list(query));

      keys.push(
        ...page.objects
          .map(({ key }) => key.slice(prefix.length))
          .filter(isMediaKey)
      );
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor !== undefined);

    return HttpServerResponse.jsonUnsafe(keys.toSorted(), {
      headers: { "cache-control": "no-store" },
    });
  });

  const readPrivate = Effect.fn("Ratcast.readPrivate")(function* readPrivate(
    path: string
  ) {
    const media = /^\/admin\/backup\/(?<slug>[^/]+)\/media$/u.exec(path)?.groups
      ?.slug;

    if (isSlug(media)) {
      return yield* catalog(media);
    }

    const show = /^\/admin\/show-state\/(?<slug>[^/]+)$/u.exec(path)?.groups
      ?.slug;

    if (isSlug(show)) {
      const state = yield* podcasts.get(show);

      return state.settings === null
        ? notFound
        : HttpServerResponse.jsonUnsafe(state, {
            headers: { "cache-control": "no-store" },
          });
    }

    const object = /^\/admin\/media\/(?<slug>[^/]+)\/(?<key>.+)$/u.exec(
      path
    )?.groups;

    if (isSlug(object?.slug) && isMediaKey(object?.key)) {
      return privateObjectResponse(
        yield* client
          .get(mediaObjectKey(object.slug, object.key))
          .pipe(Effect.orDie)
      );
    }

    return notFound;
  });

  return Effect.fn("Ratcast.backupRoute")(function* backupRoute(
    request: HttpServerRequest.HttpServerRequest,
    path: string
  ) {
    const release =
      /^\/admin\/backup\/(?<slug>[^/]+)\/feeds\/(?<generation>[1-9][0-9]*)$/u.exec(
        path
      )?.groups;

    if (
      isSlug(release?.slug) &&
      Number.isSafeInteger(Number(release?.generation))
    ) {
      return yield* feed(request, release.slug, Number(release.generation));
    }

    if (request.method === "GET") {
      return yield* readPrivate(path);
    }

    const show = path.slice("/admin/restore/".length);

    return path.startsWith("/admin/restore/") &&
      isSlug(show) &&
      request.method === "POST"
      ? yield* restore(request, show)
      : notFound;
  });
});
