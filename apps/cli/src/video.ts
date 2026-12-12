import { Companion } from "@ratcast/reader/Library";
import { PlaybackId, VideoBinding, VideoSource } from "@ratcast/reader/Video";
import { Argument, Command, Flag } from "effect/cli";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Request from "effect/http/HttpClientRequest";
import * as Response from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import {
  BindingProblem,
  bindVideo,
  PublishedIndex,
  VideoMismatch,
} from "./bind-video.ts";
import { trimBase } from "./guid.ts";
import { InvalidVideoResponse } from "./invalid-video-response.ts";
import { VideoFileError } from "./video-file-error.ts";
import { VideoRequestRejected } from "./video-request-rejected.ts";
import { VideoTransportError } from "./video-transport-error.ts";

const UploadId = Schema.String.check(Schema.isPattern(/^[a-z0-9]{10,128}$/iu));

const Asset = Schema.Struct({
  status: Schema.Literals(["preparing", "ready", "errored"]),
  created_at: Schema.String,
  duration: Schema.optionalKey(VideoBinding.fields.duration),
  playback_ids: Schema.optionalKey(
    Schema.Array(Schema.Struct({ policy: Schema.String, id: PlaybackId }))
  ),
  tracks: Schema.optionalKey(
    Schema.Array(Schema.Struct({ type: Schema.String }))
  ),
});

const Upload = Schema.Struct({
  status: Schema.Literals([
    "waiting",
    "asset_created",
    "errored",
    "cancelled",
    "timed_out",
  ]),
  asset_id: Schema.optionalKey(UploadId),
});

const Target = Schema.Struct({
  id: UploadId,
  url: Schema.String.check(Schema.isStartingWith("https://")),
});

export const VideoStatus = Schema.TaggedUnion({
  WaitingForUpload: {},
  Processing: {},
  Failed: {
    reason: Schema.Literals([
      "upload",
      "encoding",
      "no-video",
      "no-public-playback",
    ]),
  },
  Ready: {
    duration: VideoBinding.fields.duration,
    source: VideoSource.cases.Mux,
  },
});

type VideoError =
  | VideoTransportError
  | VideoRequestRejected
  | InvalidVideoResponse;

export class VideoHost extends Context.Service<
  VideoHost,
  {
    readonly inspect: (
      id: string
    ) => Effect.Effect<typeof VideoStatus.Type, VideoError>;
    readonly status: (
      id: string
    ) => Effect.Effect<typeof VideoStatus.Type, VideoError>;
    readonly upload: (
      file: string
    ) => Effect.Effect<
      string,
      VideoError | VideoFileError,
      FileSystem.FileSystem
    >;
  }
>()("Ratcast/VideoHost") {}

const { WaitingForUpload, Processing, Ready, Failed } = VideoStatus.cases;

const assetStatus = Effect.fn("Mux.assetStatus")(function* assetStatus(
  asset: typeof Asset.Type
) {
  if (asset.status === "preparing") {
    return Processing.make({});
  }

  if (asset.status === "errored") {
    return Failed.make({ reason: "encoding" });
  }

  if (!(asset.tracks ?? []).some((track) => track.type === "video")) {
    return Failed.make({ reason: "no-video" });
  }

  const playback = Option.fromUndefinedOr(
    asset.playback_ids?.find((p) => p.policy === "public")
  );

  if (Option.isNone(playback)) {
    return Failed.make({ reason: "no-public-playback" });
  }

  return yield* Ready.makeEffect({
    duration: asset.duration ?? 0,
    source: yield* VideoSource.cases.Mux.makeEffect({
      playbackId: playback.value.id,
      uploadedAt: Number(asset.created_at) * 1000,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new InvalidVideoResponse({
            cause: Redacted.make(cause),
            operation: "upload date",
          })
      )
    ),
  }).pipe(
    Effect.mapError(
      (cause) =>
        new InvalidVideoResponse({
          cause: Redacted.make(cause),
          operation: "duration",
        })
    )
  );
});

export const mux = Layer.effect(
  VideoHost,
  Effect.gen(function* mux() {
    const client = yield* HttpClient.HttpClient;
    const id = yield* Config.Redacted("MUX_TOKEN_ID");
    const secret = yield* Config.Redacted("MUX_TOKEN_SECRET");
    const root = "https://api.mux.com/video/v1";
    const authorize = Request.basicAuth(id, secret);

    const execute = Effect.fn("Mux.execute")(function* execute(
      operation: string,
      request: Request.HttpClientRequest
    ) {
      const response = yield* client.execute(request).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, {
          redirect: "manual",
        }),
        Effect.mapError(
          (cause) =>
            new VideoTransportError({ cause: Redacted.make(cause), operation })
        )
      );

      if (response.status < 200 || response.status >= 300) {
        return yield* new VideoRequestRejected({
          operation,
          status: response.status,
        });
      }

      return response;
    });

    const inspect = Effect.fn("Mux.inspect")(function* inspect(asset: string) {
      const response = yield* execute(
        "asset",
        authorize(Request.get(`${root}/assets/${encodeURIComponent(asset)}`))
      );

      const result = yield* Response.schemaBodyJson(
        Schema.Struct({ data: Asset })
      )(response).pipe(
        Effect.mapError(
          (cause) =>
            new InvalidVideoResponse({
              cause: Redacted.make(cause),
              operation: "asset",
            })
        )
      );

      return yield* assetStatus(result.data);
    });

    const status = Effect.fn("Mux.status")(function* status(uploadId: string) {
      const response = yield* execute(
        "upload",
        authorize(
          Request.get(`${root}/uploads/${encodeURIComponent(uploadId)}`)
        )
      );

      const { data } = yield* Response.schemaBodyJson(
        Schema.Struct({ data: Upload })
      )(response).pipe(
        Effect.mapError(
          (cause) =>
            new InvalidVideoResponse({
              cause: Redacted.make(cause),
              operation: "upload",
            })
        )
      );

      if (data.status === "waiting") {
        return WaitingForUpload.make({});
      }

      if (data.status !== "asset_created") {
        return Failed.make({ reason: "upload" });
      }

      if (data.asset_id === undefined) {
        return yield* new InvalidVideoResponse({ operation: "upload asset" });
      }

      return yield* inspect(data.asset_id);
    });

    const upload = Effect.fn("Mux.upload")(function* upload(file: string) {
      const fs = yield* FileSystem.FileSystem;

      const fileError = (cause: typeof Schema.Unknown.Type) =>
        new VideoFileError({ file, cause });

      const info = yield* fs.stat(file).pipe(Effect.mapError(fileError));

      if (
        info.type !== "File" ||
        info.size === 0n ||
        !file.toLowerCase().endsWith(".mp4")
      ) {
        return yield* new VideoFileError({ file });
      }

      const request = Request.post(`${root}/uploads`).pipe(
        authorize,
        Request.bodyJsonUnsafe({
          timeout: 86_400,
          new_asset_settings: {
            playback_policies: ["public"],
            video_quality: "basic",
            max_resolution_tier: "1080p",
          },
        })
      );

      const response = yield* execute("create", request);

      const { data } = yield* Response.schemaBodyJson(
        Schema.Struct({ data: Target })
      )(response).pipe(
        Effect.mapError(
          (cause) =>
            new InvalidVideoResponse({
              cause: Redacted.make(cause),
              operation: "create",
            })
        )
      );

      const put = yield* Request.bodyFile(Request.put(data.url), file, {
        contentType: "video/mp4",
      }).pipe(Effect.mapError(fileError));

      yield* execute("send", put);

      return data.id;
    });

    return VideoHost.of({ inspect, status, upload });
  })
);

const printStatus = (value: typeof VideoStatus.Type) =>
  Console.log(JSON.stringify(value, null, 2));

const upload = Command.make(
  "upload",
  {
    file: Argument.Path("file", { pathType: "file", mustExist: true }),
    publicPlayback: Flag.Boolean("public-playback"),
  },
  Effect.fn("Video.upload")(function* upload({ file, publicPlayback }) {
    if (!publicPlayback) {
      return yield* Console.log(
        "Pass --public-playback to upload an MP4 to Mux and create a public playback ID."
      );
    }

    const host = yield* VideoHost;
    const uploadId = yield* host.upload(file);

    return yield* Console.log(JSON.stringify({ uploadId }));
  })
).pipe(
  Command.withDescription("Send a local MP4 to Mux with --public-playback")
);

const statusCommand = Command.make(
  "status",
  { id: Argument.String("upload-id") },
  Effect.fn("Video.status")(function* status({ id }) {
    const host = yield* VideoHost;
    const uploadId = yield* Schema.decodeEffect(UploadId)(id);
    yield* printStatus(yield* host.status(uploadId));
  })
).pipe(
  Command.withDescription(
    "Resolve a direct upload to its public playback details"
  )
);

const inspect = Command.make(
  "inspect",
  { id: Argument.String("asset-id") },
  Effect.fn("Video.inspect")(function* inspect({ id }) {
    const host = yield* VideoHost;
    const assetId = yield* Schema.decodeEffect(UploadId)(id);
    yield* printStatus(yield* host.inspect(assetId));
  })
).pipe(
  Command.withDescription("Read an existing Mux asset without changing it")
);

const bind = Command.make(
  "bind",
  {
    episode: Argument.String("episode"),
    id: Argument.String("upload-or-asset-id"),
    asset: Flag.Boolean("asset").pipe(Flag.withDefault(false)),
    url: Flag.String("url").pipe(
      Flag.withFallbackConfig(Config.String("RATCAST_URL"))
    ),
    reader: Flag.Path("reader", { pathType: "file", mustExist: true }).pipe(
      Flag.optional
    ),
    output: Flag.String("output"),
  },
  Effect.fn("Video.plan")(function* plan({
    episode,
    id,
    asset,
    url,
    reader,
    output,
  }) {
    const host = yield* VideoHost;
    const key = yield* Schema.decodeEffect(UploadId)(id);
    const status = yield* asset ? host.inspect(key) : host.status(key);

    if (!VideoStatus.guards.Ready(status)) {
      yield* printStatus(status);

      return yield* new VideoMismatch({
        episode,
        reason: BindingProblem.cases.Unavailable.make({
          status: VideoStatus.guards.Failed(status)
            ? status.reason
            : status._tag,
        }),
      });
    }

    const response = yield* HttpClient.get(`${trimBase(url)}/index.json`);
    const index = yield* Response.schemaBodyJson(PublishedIndex)(response);
    const fs = yield* FileSystem.FileSystem;

    const decodeReader = Schema.decodeEffect(Schema.fromJsonString(Companion), {
      onExcessProperty: "error",
    });

    const previous = yield* reader.pipe(
      Option.map((file) =>
        fs.readFileString(file).pipe(Effect.flatMap(decodeReader))
      ),
      Effect.transposeOption
    );

    const proposed = yield* bindVideo(index, previous, episode, status);

    yield* fs.writeFileString(
      output,
      `${JSON.stringify(proposed, null, 2)}\n`,
      { flag: "wx" }
    );

    return yield* Console.log(
      JSON.stringify({ episode, output, slug: proposed.slug })
    );
  })
).pipe(
  Command.withDescription(
    "Write a new reader file for review without uploading it. Use --asset for an existing Mux asset."
  )
);

export const video = Command.make("video").pipe(
  Command.withDescription(
    "Upload an MP4 to Mux or inspect the public playback details"
  ),
  Command.withSubcommands([upload, statusCommand, inspect, bind]),
  Command.provide(mux)
);
