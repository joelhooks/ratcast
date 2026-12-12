import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { VideoSource } from "@ratcast/reader/Video";
import { Command } from "effect/cli";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { BindingProblem, bindVideo, VideoMismatch } from "../src/bind-video.ts";
import { mux, video, VideoHost } from "../src/video.ts";

const testRuntime = (request: typeof fetch) =>
  mux.pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, request)),
    Layer.provide(
      Layer.succeed(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({
          MUX_TOKEN_ID: "example-id",
          MUX_TOKEN_SECRET: "example-secret",
        })
      )
    )
  );

const asset = {
  status: "ready",
  created_at: "1704067200",
  duration: 120.1,
  tracks: [{ type: "audio" }, { type: "video" }],
  playback_ids: [
    { id: "signedPlaybackId", policy: "signed" },
    { id: "publicPlaybackId", policy: "public" },
  ],
};

it.effect(
  "only ready video with public playback can be attached to a release",
  () => {
    const responses = [
      { status: "waiting" },
      { status: "errored" },
      { status: "asset_created", asset_id: "privateAssetId" },
      { ...asset, status: "preparing" },
      { ...asset, status: "errored" },
      { ...asset, tracks: [{ type: "audio" }] },
      { ...asset, playback_ids: [asset.playback_ids[0]] },
      asset,
    ];

    const request: typeof fetch = (_url, init) => {
      expect(new Headers(init?.headers).get("authorization")).toMatch(
        /^Basic /u
      );
      expect(init?.redirect).toBe("manual");

      return Promise.resolve(Response.json({ data: responses.shift() }));
    };

    return Effect.gen(function* playback() {
      const host = yield* VideoHost;
      expect((yield* host.status("upload"))._tag).toEqual("WaitingForUpload");
      expect(yield* host.status("upload")).toMatchObject({ reason: "upload" });
      expect((yield* host.status("upload"))._tag).toEqual("Processing");

      for (const reason of ["encoding", "no-video", "no-public-playback"]) {
        expect(yield* host.inspect("asset")).toMatchObject({ reason });
      }

      const ready = yield* host.inspect("asset");
      expect(ready).toMatchObject({
        duration: 120.1,
        source: {
          playbackId: "publicPlaybackId",
          uploadedAt: 1_704_067_200_000,
        },
      });
      expect(JSON.stringify(ready)).not.toContain("signedPlaybackId");
    }).pipe(Effect.provide(testRuntime(request)));
  }
);

it.effect(
  "the signed storage PUT carries video bytes without Mux credentials",
  () => {
    const target = "https://storage.example.test/put?temporary=private";

    const request: typeof fetch = (url, init) => {
      if (init?.method === "POST") {
        return Promise.resolve(
          Response.json({ data: { id: "privateUpload", url: target } })
        );
      }

      expect(url instanceof Request ? url.url : String(url)).toBe(target);
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
      expect(init?.method).toBe("PUT");

      return new Response(init?.body).text().then((body) => {
        expect(body).toBe("video contents");

        return new Response(null, { status: 200 });
      });
    };

    return Effect.gen(function* upload() {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const file = `${dir}/episode.mp4`;
      yield* fs.writeFileString(file, "video contents");
      const host = yield* VideoHost;
      expect(yield* host.upload(file)).toBe("privateUpload");
    }).pipe(
      Effect.provide(Layer.merge(testRuntime(request), NodeServices.layer))
    );
  }
);

it.effect("rejects unexpected provider data and refuses redirects", () => {
  const replies = [
    Response.json({ data: { ...asset, created_at: "bad-date" } }),
    new Response(null, { status: 302 }),
  ];

  const request: typeof fetch = () =>
    Promise.resolve(replies.shift() ?? Response.error());

  return Effect.gen(function* failures() {
    const host = yield* VideoHost;

    for (const tag of ["InvalidVideoResponse", "VideoRequestRejected"]) {
      const result = yield* host.inspect("asset").pipe(Effect.result);
      expect(Result.isFailure(result) && result.failure._tag).toBe(tag);
    }
  }).pipe(Effect.provide(testRuntime(request)));
});

it.effect(
  "bind writes a new companion, preserves notes and checks the live duration",
  () => {
    const endpoint = "https://podcast.example.test";

    const show = {
      slug: "talks",
      podcastGuid: "f64e3e5c-ca1e-453e-b959-6498c44e9c03",
      hasReader: true,
    };

    const recording = {
      id: "first",
      guid: "talks:first",
      audio: `${endpoint}/media/talks/audio.mp3`,
      duration: 120,
    };

    const run = Command.runWith(video, { version: "test" });

    const request: typeof fetch = (url, init) => {
      if (
        (url instanceof Request ? url.url : String(url)) ===
        `${endpoint}/index.json`
      ) {
        expect(new Headers(init?.headers).has("authorization")).toBe(false);

        return Promise.resolve(
          Response.json({ show, recordings: [recording] })
        );
      }

      if (
        (url instanceof Request ? url.url : String(url)).includes("/uploads/")
      ) {
        return Promise.resolve(
          Response.json({
            data: { status: "asset_created", asset_id: "privateAssetId" },
          })
        );
      }

      return Promise.resolve(Response.json({ data: asset }));
    };

    return Effect.gen(function* verifyBinding() {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const reader = `${dir}/reader.json`;
      const output = `${dir}/proposed.json`;

      const current = {
        slug: show.slug,
        podcastGuid: show.podcastGuid,
        episodes: [],
        subject: "Conversations",
      };

      yield* fs.writeFileString(reader, JSON.stringify(current));

      const args = [
        "bind",
        "first",
        "privateAssetId",
        "--asset",
        "--url",
        endpoint,
        "--output",
        output,
      ];

      const noReader = yield* run(args).pipe(Effect.result);
      expect(Result.isFailure(noReader)).toBe(true);
      expect(yield* fs.exists(output)).toBe(false);

      const complete = [...args, "--reader", reader];
      recording.duration = 102;
      expect(Result.isFailure(yield* run(complete).pipe(Effect.result))).toBe(
        true
      );
      expect(yield* fs.exists(output)).toBe(false);
      recording.duration = 120;
      yield* run(complete.filter((flag) => flag !== "--asset"));
      const result = yield* fs.readFileString(output);
      expect(JSON.parse(result)).toMatchObject({
        ...current,
        videos: [
          {
            id: "first",
            guid: recording.guid,
            audio: recording.audio,
            duration: asset.duration,
            source: { playbackId: "publicPlaybackId" },
          },
        ],
      });
      expect(result).not.toContain("privateAssetId");
      expect(yield* fs.readFileString(reader)).toBe(JSON.stringify(current));
      expect(Result.isFailure(yield* run(complete).pipe(Effect.result))).toBe(
        true
      );
    }).pipe(
      Effect.provideService(FetchHttpClient.Fetch, request),
      Effect.provide(Layer.merge(FetchHttpClient.layer, NodeServices.layer)),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({
          MUX_TOKEN_ID: "example-id",
          MUX_TOKEN_SECRET: "example-secret",
        })
      )
    );
  }
);

it.effect(
  "binding another episode cannot roll back an existing stream from a stale reader file",
  () =>
    Effect.gen(function* staleReader() {
      const show = { slug: "talks", podcastGuid: "first-show" };
      const audio = "https://podcast.example.test/episode.mp3";
      const old = { id: "old", guid: "old-guid", audio, duration: 90 };
      const next = { id: "next", guid: "second-guid", audio, duration: 90 };

      const index = {
        show: { ...show, hasReader: true },
        recordings: [
          {
            ...old,
            watch: { playback: "https://stream.mux.com/currentPlayback.m3u8" },
          },
          next,
        ],
      };

      const source = VideoSource.cases.Mux.make({
        playbackId: "priorPlayback",
        uploadedAt: 1_704_067_200_000,
      });

      const reader = { ...show, episodes: [], videos: [{ ...old, source }] };

      const result = yield* bindVideo(index, Option.some(reader), next.id, {
        duration: 90,
        source,
      }).pipe(Effect.result);

      const failure = Result.isFailure(result) && result.failure;
      expect(Schema.is(VideoMismatch)(failure) && failure.reason).toEqual(
        BindingProblem.cases.StaleVideo.make({ id: old.id })
      );
    })
);
