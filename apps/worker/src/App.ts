import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as DomainHttp from "@alchemy.run/domain/Http";
import { OperatorApi } from "@ratcast/domain/OperatorApi.api";
import { Podcast } from "@ratcast/domain/Podcast/Podcast.aggregate";
import { ShowSlug } from "@ratcast/domain/Podcast/Podcast.id";
import { currentShowStatus } from "@ratcast/domain/Podcast/ShowStatus.view";
import {
  AudioType,
  Episode,
  ImageType,
  MediaKey,
  TranscriptType,
} from "@ratcast/domain/Podcast/Values";
import { Ratcast, RatcastHandlers } from "@ratcast/domain/Ratcast.model";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { announceLayer, configuredPublishers } from "./Announce.ts";
import type { Publisher } from "./Announce.ts";
import { BackupRoutes } from "./BackupRoutes.ts";
import { Grants } from "./Grants.ts";
import { immutableCache, mediaObjectKey, showsPrefix } from "./Keys.ts";
import { McpRoute } from "./Mcp.ts";
import { bearerAuthorized, OperatorTokenLive } from "./OperatorToken.ts";
import { PrivateObjects, PrivateObjectsLive } from "./PrivateBucket.ts";
import { notFound, PublicRoutes } from "./PublicRoutes.ts";
import { ReaderRoutes, isReaderPath } from "./ReaderRoutes.ts";
import { Reconciler } from "./Reconciler.ts";
import { recordMp3Header, storedDuration } from "./stats/MediaMeasurement.ts";
import { observeBody, rawHit, statsKeyConfig } from "./stats/Record.ts";
import type { MediaAudio } from "./stats/Record.ts";
import { parseQuery, reportStats } from "./stats/Rollup.ts";
import { Stats, StatsLive } from "./stats/StatsBuffer.ts";

export const apiPrefix = "/api";

export const maxUploadBytes = 100 * 1024 * 1024 - 1;

const OperatorHttp = DomainHttp.toHttpApi(OperatorApi, {
  expose: [
    "CreateShow",
    "PutEpisode",
    "Publish",
    "SchedulePublish",
    "Redrive",
    "Abandon",
    "UpdateShow",
    "PrepareRelease",
    "Discard",
    "DiscardAgentEdit",
    "CancelSchedule",
    "CorrectEpisode",
    "WithdrawEpisode",
  ],
});

const OperatorHttpLive = HttpApiBuilder.layer(OperatorHttp.api).pipe(
  Layer.provide(OperatorHttp.layer),
  Layer.provide([HttpPlatform.layer, Etag.layer])
);

const isSlug = Schema.is(ShowSlug);

const showTarget = Schema.is(Schema.Struct({ target: ShowSlug }));

const isMediaKey = Schema.is(MediaKey);

const isUploadType = Schema.is(
  Schema.Union([
    AudioType,
    ImageType,
    TranscriptType,
    Schema.Literal("application/json+chapters"),
  ])
);

const uploadType = (header: string | undefined) => {
  const base = header?.split(";", 1)[0]?.trim().toLowerCase();

  return base === "audio/mp3" || base === "audio/x-mpeg" ? "audio/mpeg" : base;
};

const episodePutPayload = Schema.is(
  Schema.Struct({
    target: ShowSlug,
    input: Schema.Struct({ episode: Episode }),
  })
);

const unauthorized = HttpServerResponse.text("Unauthorized.", { status: 401 });

const badPath = HttpServerResponse.text(
  "The path has a malformed percent-encoding.",
  { status: 400 }
);

const durationHeader = "x-ratcast-duration";

const adminMedia = /^\/admin\/media\/(?<slug>[^/]+)\/(?<key>.+)$/u;

const reading = (method: string) => method === "HEAD" || method === "GET";

const feedPath = /^\/shows\/(?<slug>[^/]+)\/feed\.xml$/u;

const mediaPath = /^\/media\/(?<slug>[^/]+)\/(?<key>.+)$/u;

const statsPath = /^\/api\/stats\/(?<slug>[^/]+)$/u;

const mediaFailure = HttpServerResponse.text(
  "Ratcast could not answer this request.",
  { status: 500 }
);

export const ratcastLayer = <A, E, R, P = never>(
  releaseObjects: Layer.Layer<A, E, R>,
  publishers:
    | Effect.Effect<readonly Publisher[], never, P>
    | typeof configuredPublishers = configuredPublishers
) =>
  Layer.merge(OperatorTokenLive, StatsLive).pipe(
    Layer.provideMerge(Ratcast.layer(RatcastHandlers)),
    Layer.provide(releaseObjects),
    Layer.provideMerge(announceLayer(publishers)),
    Layer.provideMerge(DomainCloudflare.layerDurableObjects()),
    Layer.provideMerge(PrivateObjectsLive)
  );

export type Route<R = never> = (
  request: HttpServerRequest.HttpServerRequest,
  path: string
) => Effect.Effect<
  Option.Option<HttpServerResponse.HttpServerResponse>,
  never,
  R
>;

export const RatcastApp = Effect.gen(function* makeRatcastApp() {
  const { client } = yield* PrivateObjects;
  const routes = yield* PublicRoutes;
  const reader = yield* ReaderRoutes;
  const stats = yield* Stats;
  const reconcile = yield* Reconciler;
  const api = yield* HttpRouter.toHttpEffect(OperatorHttpLive);
  const podcasts = yield* Podcast;
  const grants = yield* Grants;
  const backups = yield* BackupRoutes;
  const mcp = yield* McpRoute;

  const upload = Effect.fn("Ratcast.upload")(function* upload(
    request: HttpServerRequest.HttpServerRequest,
    slug: string,
    key: string
  ) {
    const type = uploadType(request.headers["content-type"]);
    const length = Number(request.headers["content-length"] ?? Number.NaN);

    if (!isSlug(slug) || !isMediaKey(key)) {
      return notFound;
    }

    if (!isUploadType(type)) {
      return HttpServerResponse.text(
        "Upload audio, podcast chapters JSON, an SRT or VTT transcript, or a PNG or JPEG cover.",
        { status: 415 }
      );
    }

    if (!Number.isInteger(length) || length <= 0 || length > maxUploadBytes) {
      return HttpServerResponse.text(
        "Send a Content-Length under 100 MB; larger files need multipart upload.",
        { status: 411 }
      );
    }

    const duration = Number(request.headers[durationHeader] ?? Number.NaN);

    const customMetadata: Record<string, string> = {};

    if (Number.isFinite(duration) && duration > 0) {
      customMetadata.duration = String(Math.ceil(duration));
    }

    const objectKey = mediaObjectKey(slug, key);

    const written = yield* client
      .put(objectKey, request.stream, {
        contentLength: length,
        onlyIf: { etagDoesNotMatch: "*" },
        httpMetadata: { contentType: type, cacheControl: immutableCache },
        customMetadata,
      })
      .pipe(Effect.orDie);

    if (written === null) {
      return HttpServerResponse.text(
        "Media keys are immutable; this key already exists.",
        { status: 409 }
      );
    }

    if (type === "audio/mpeg") {
      yield* recordMp3Header(
        client,
        objectKey,
        written.etag,
        written.size
      ).pipe(
        Effect.catchCause(() =>
          Effect.logWarning("ratcast MP3 measurement unavailable")
        )
      );
    }

    return HttpServerResponse.jsonUnsafe(
      { key, size: written.size, etag: written.etag },
      { status: 201 }
    );
  });

  const describe = Effect.fn("Ratcast.describeMedia")(function* describe(
    slug: string,
    key: string
  ) {
    if (!isSlug(slug) || !isMediaKey(key)) {
      return notFound;
    }

    const meta = yield* client
      .head(mediaObjectKey(slug, key))
      .pipe(Effect.orDie);

    if (meta === null) {
      return notFound;
    }

    const headers = new Headers({
      "content-length": String(meta.size),
      "content-type":
        meta.httpMetadata?.contentType ?? "application/octet-stream",
      "cache-control": "no-store",
    });

    const duration = meta.customMetadata?.duration;

    if (duration !== undefined) {
      headers.set(durationHeader, duration);
    }

    return HttpServerResponse.empty({ status: 200, headers });
  });

  const admin = Effect.fn("Ratcast.admin")(function* admin(
    request: HttpServerRequest.HttpServerRequest,
    path: string
  ) {
    if (!(yield* bearerAuthorized(request.headers.authorization))) {
      return unauthorized;
    }

    if (request.method === "PUT" && path.startsWith("/admin/reader/")) {
      return yield* reader.upload(request, path.slice("/admin/reader/".length));
    }

    if (path === "/admin/grants") {
      if (request.method === "POST") {
        return yield* grants.issue(request);
      }

      if (request.method === "GET") {
        return yield* grants.list();
      }
    }

    if (path.startsWith("/admin/grants/") && request.method === "DELETE") {
      return yield* grants.revoke(path.slice("/admin/grants/".length));
    }

    const target = adminMedia.exec(path)?.groups;

    if (target !== undefined && request.method === "PUT") {
      return yield* upload(request, target.slug ?? "", target.key ?? "");
    }

    if (target !== undefined && request.method === "HEAD") {
      return yield* describe(target.slug ?? "", target.key ?? "");
    }

    if (path === "/admin/reconcile" && request.method === "POST") {
      return HttpServerResponse.jsonUnsafe(yield* reconcile());
    }

    return yield* backups(request, path);
  });

  const measure = (
    request: HttpServerRequest.HttpServerRequest,
    response: HttpServerResponse.HttpServerResponse,
    slug: string,
    audio?: MediaAudio
  ) =>
    Effect.gen(function* measureResponse() {
      const key = yield* statsKeyConfig.pipe(
        Effect.orElseSucceed(() => Option.none())
      );

      if (Option.isNone(key)) {
        return response;
      }

      const measured =
        audio === undefined
          ? { response, transferred: Effect.succeed(0) }
          : observeBody(response);

      yield* Cloudflare.waitUntil(
        rawHit({
          key: key.value,
          slug,
          audio,
          request,
          transferred: measured.transferred,
          status: response.status,
        }).pipe(
          Effect.flatMap(stats.append),
          Effect.catchCause(() =>
            Effect.logWarning("ratcast stats record failed")
          )
        )
      );

      return measured.response;
    });

  const readStats = Effect.fn("Ratcast.readStats")(function* readStats(
    request: HttpServerRequest.HttpServerRequest,
    slug: string,
    params: URLSearchParams
  ) {
    if (!(yield* bearerAuthorized(request.headers.authorization))) {
      return unauthorized;
    }

    if (!isSlug(slug)) {
      return notFound;
    }

    const query = parseQuery(params, yield* Clock.currentTimeMillis);

    if (query === null) {
      return HttpServerResponse.text(
        "Use UTC from/to dates (YYYY-MM-DD, at most 366 days) and by=episode|day|app|device|country.",
        { status: 400 }
      );
    }

    return yield* reportStats(client, slug, query).pipe(
      Effect.map((report) =>
        HttpServerResponse.jsonUnsafe(report, {
          headers: { "cache-control": "no-store" },
        })
      ),
      Effect.catchCause(() =>
        Effect.logWarning("ratcast stats read failed").pipe(
          Effect.as(mediaFailure)
        )
      )
    );
  });

  const mediaResponse = Effect.fnUntraced(function* servePublicMedia(
    request: HttpServerRequest.HttpServerRequest,
    target: Readonly<Record<string, string>>
  ) {
    const head = request.method === "HEAD";

    if (!head && request.method !== "GET") {
      return yield* measure(request, notFound, "_unresolved");
    }

    let slug = "_unresolved";
    let audio: MediaAudio | undefined;

    const response = yield* routes
      .media(
        target.slug ?? "",
        target.key ?? "",
        head,
        request.headers,
        (resolved, asset) => {
          slug = resolved;
          audio = asset;
        }
      )
      .pipe(
        Effect.catchCause(() =>
          Effect.logWarning("ratcast media request failed").pipe(
            Effect.as(mediaFailure)
          )
        )
      );

    return yield* measure(request, response, slug, audio);
  });

  const showStatus = Effect.fnUntraced(function* readShowStatus(
    request: HttpServerRequest.HttpServerRequest,
    slug: string
  ) {
    if (!(yield* bearerAuthorized(request.headers.authorization))) {
      return unauthorized;
    }

    return isSlug(slug)
      ? HttpServerResponse.jsonUnsafe(
          currentShowStatus(yield* podcasts.get(slug)),
          { headers: { "cache-control": "no-store" } }
        )
      : notFound;
  });

  const apiResponse = Effect.fnUntraced(function* serveOperatorApi(
    request: HttpServerRequest.HttpServerRequest,
    url: URL,
    decodedPath: string
  ) {
    if (decodedPath.replace(/\/+$/u, "") === `${apiPrefix}/RestoreShow`) {
      return (yield* bearerAuthorized(request.headers.authorization))
        ? notFound
        : unauthorized;
    }

    const path = url.pathname.slice(apiPrefix.length);
    const routed = request.modify({ url: `${path}${url.search}` });

    if (
      path === "/CreateShow" &&
      request.method === "POST" &&
      (yield* bearerAuthorized(request.headers.authorization))
    ) {
      const payload = yield* routed.json.pipe(Effect.orElseSucceed(() => null));

      if (
        showTarget(payload) &&
        (yield* podcasts.get(payload.target)).settings === null
      ) {
        const staged = yield* client
          .list({ prefix: `${showsPrefix}${payload.target}/feeds/`, limit: 1 })
          .pipe(Effect.orDie);

        if (staged.objects.length > 0) {
          return HttpServerResponse.text(
            "This show has staged restore feeds. Resume the original restore or choose a different slug.",
            { status: 409 }
          );
        }
      }
    }

    if (
      path === "/PutEpisode" &&
      request.method === "POST" &&
      (yield* bearerAuthorized(request.headers.authorization))
    ) {
      const payload = yield* routed.json.pipe(Effect.orElseSucceed(() => null));

      if (episodePutPayload(payload)) {
        const { episode } = payload.input;

        const object = yield* client
          .head(mediaObjectKey(payload.target, episode.audioKey))
          .pipe(Effect.orDie);

        const duration = storedDuration(object?.customMetadata);

        if (duration !== null && Math.abs(duration - episode.duration) > 2) {
          return HttpServerResponse.text(
            "Episode duration differs from uploaded media by more than two seconds.",
            { status: 422 }
          );
        }
      }
    }

    return yield* api.pipe(
      Effect.provideService(HttpServerRequest.HttpServerRequest, routed)
    );
  });

  const serve = <R = never>(extra?: Route<R>) =>
    Effect.gen(function* serveRequest() {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = new URL(request.url, "http://ratcast.invalid");

      const decoded = yield* Effect.try(() =>
        decodeURIComponent(url.pathname)
      ).pipe(Effect.option);

      if (Option.isNone(decoded)) {
        return mediaPath.test(url.pathname)
          ? yield* measure(request, badPath, "_unresolved")
          : badPath;
      }

      const path = decoded.value;

      if (isReaderPath(path, request.method)) {
        return yield* reader.serve(request, path, url);
      }

      const feed = feedPath.exec(path)?.groups?.slug;

      if (feed !== undefined && reading(request.method)) {
        return yield* routes.feed(feed, request.method === "HEAD");
      }

      const media = mediaPath.exec(path)?.groups;

      if (media !== undefined) {
        return yield* mediaResponse(request, media);
      }

      const showStats = statsPath.exec(path)?.groups?.slug;

      if (showStats !== undefined && request.method === "GET") {
        return yield* readStats(request, showStats, url.searchParams);
      }

      if (path === "/mcp") {
        return yield* mcp(request);
      }

      if (path.startsWith("/admin/")) {
        return yield* admin(request, path);
      }

      if (
        path.startsWith(`${apiPrefix}/ShowStatus/`) &&
        request.method === "GET"
      ) {
        const slug = path.slice(`${apiPrefix}/ShowStatus/`.length);

        return yield* showStatus(request, slug);
      }

      if (path.startsWith(`${apiPrefix}/`)) {
        return yield* apiResponse(request, url, path);
      }

      const answered =
        extra === undefined ? Option.none() : yield* extra(request, path);

      return Option.getOrElse(answered, () => notFound);
    }).pipe(
      Effect.scoped,
      Effect.catchCause((cause) =>
        Effect.logError("ratcast request failed", cause).pipe(
          Effect.as(
            HttpServerResponse.text("Ratcast could not answer this request.", {
              status: 500,
            })
          )
        )
      )
    );

  return {
    reconcile,
    serve,
    rollupStats: stats.rollup,
    refreshReader: reader.refresh,
  };
});
