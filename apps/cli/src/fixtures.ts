import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";

export class FixtureFailed extends Schema.TaggedError<
  FixtureFailed,
  { readonly brand: unique symbol }
>()("FixtureFailed", {
  fixture: Schema.Literals(["tone", "cover"]),
  exitCode: Schema.Int,
}) {
  override get message() {
    return `ffmpeg exited ${this.exitCode} while making the ${this.fixture}`;
  }
}

export const toneSeconds = 30;

export const coverPixels = 1400;

const run = Effect.fn("Ratcast.ffmpeg")(function* run(
  label: "tone" | "cover",
  args: readonly string[]
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const code = yield* spawner.exitCode(
    ChildProcess.make("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      ...args,
    ])
  );

  return code === 0
    ? yield* Effect.void
    : yield* new FixtureFailed({
        fixture: label,
        exitCode: code,
      });
});

export const writeFixtures = Effect.fn("Ratcast.writeFixtures")(
  function* writeFixtures(directory: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const audio = path.join(directory, "tone.mp3");
    const cover = path.join(directory, "cover.png");

    yield* fs.makeDirectory(directory, { recursive: true });
    yield* run("tone", [
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=440:duration=${toneSeconds}:sample_rate=44100`,
      "-ac",
      "1",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "64k",
      "-map_metadata",
      "-1",
      "-fflags",
      "+bitexact",
      "-flags:a",
      "+bitexact",
      audio,
    ]);
    yield* run("cover", [
      "-f",
      "lavfi",
      "-i",
      `color=c=0x3b2a52:s=${coverPixels}x${coverPixels}`,
      "-frames:v",
      "1",
      "-fflags",
      "+bitexact",
      cover,
    ]);

    const audioInfo = yield* fs.stat(audio);
    const coverInfo = yield* fs.stat(cover);

    return {
      audio: { file: audio, size: Number(audioInfo.size) },
      cover: { file: cover, size: Number(coverInfo.size) },
    };
  }
);
