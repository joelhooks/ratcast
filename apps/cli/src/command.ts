import { Argument, Command, Flag } from "effect/cli";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { backupShow, restoreShow } from "./backup.ts";
import {
  manageGrant,
  privateMedia,
  putMedia,
  reconcile,
  sendCommand,
  showStatus,
  statsReport,
  typeFor,
} from "./client.ts";
import type { Json } from "./client.ts";
import { writeFixtures } from "./fixtures.ts";
import { feedAddress, podcastGuid, trimBase } from "./guid.ts";
import { importBundles } from "./import.ts";
import { uploadReader } from "./reader-upload.ts";
import { wiki } from "./reader.ts";
import { refreshAgentSnapshot } from "./stats-agents.ts";
import { probeDuration, verifyFeed } from "./verify.ts";
import { video } from "./video.ts";

export const VERSION = "0.1.0";

export class BadInput extends Schema.TaggedError<
  BadInput,
  { readonly brand: unique symbol }
>()("BadInput", {
  reason: Schema.Literals([
    "cover-format",
    "unknown-media-type",
    "missing-duration",
    "incompatible-schedule",
    "invalid-schedule",
    "empty-correction",
    "grant-expiry",
    "missing-releases",
  ]),
  message: Schema.String,
}) {}

const url = Flag.String("url").pipe(
  Flag.withFallbackConfig(Config.String("RATCAST_URL")),
  Flag.withDescription("Ratcast Worker base URL (or RATCAST_URL)")
);

const token = Flag.Redacted("token").pipe(
  Flag.withFallbackConfig(Config.Redacted("RATCAST_OPERATOR_TOKEN")),
  Flag.withDescription("Operator bearer token (or RATCAST_OPERATOR_TOKEN)")
);

const slug = Argument.String("slug").pipe(
  Argument.withDescription("Show slug, lowercase letters, digits and dashes")
);

const print = (value: Json) => Console.log(JSON.stringify(value, null, 2));

const showFlags = {
  url,
  token,
  slug,
  title: Flag.String("title"),
  description: Flag.String("description"),
  author: Flag.String("author"),
  ownerName: Flag.String("owner-name"),
  ownerEmail: Flag.String("owner-email"),
  language: Flag.String("language").pipe(Flag.withDefault("en")),
  category: Flag.String("category").pipe(Flag.withDefault("Technology")),
  subcategory: Flag.String("subcategory").pipe(Flag.optional),
  explicit: Flag.Boolean("explicit").pipe(Flag.withDefault(false)),
  showType: Flag.Literals("show-type", ["episodic", "serial"]).pipe(
    Flag.withDefault("episodic")
  ),
  cover: Flag.String("cover").pipe(
    Flag.withDescription("Media key of the uploaded cover image")
  ),
  publicBase: Flag.String("public-base").pipe(
    Flag.optional,
    Flag.withDescription(
      "Public origin for feed and media links (default --url)"
    )
  ),
  guid: Flag.String("guid").pipe(
    Flag.optional,
    Flag.withDescription("podcast:guid (default UUIDv5 of the feed address)")
  ),
};

const sendSettings = (
  input: Command.Command.Config.Infer<typeof showFlags>,
  operation: "CreateShow" | "UpdateShow"
) =>
  Effect.gen(function* sendSettingsCommand() {
    const base = trimBase(Option.getOrElse(input.publicBase, () => input.url));

    const coverType = typeFor(input.cover);

    if (coverType === undefined || !coverType.startsWith("image/")) {
      return yield* new BadInput({
        reason: "cover-format",
        message: "--cover must name a .png, .jpg or .jpeg media key",
      });
    }

    const settings = {
      title: input.title,
      description: input.description,
      author: input.author,
      ownerName: input.ownerName,
      ownerEmail: input.ownerEmail,
      language: input.language,
      category: input.category,
      subcategory: Option.getOrNull(input.subcategory),
      explicit: input.explicit,
      type: input.showType,
      coverKey: input.cover,
      coverType,
      podcastGuid: Option.isSome(input.guid)
        ? input.guid.value
        : yield* podcastGuid(feedAddress(base, input.slug)),
      publicBase: base,
    };

    const idBasis =
      operation === "CreateShow"
        ? { settings }
        : { settings, at: yield* Clock.currentTimeMillis };

    return yield* print(
      yield* sendCommand(input, operation, input.slug, { settings }, idBasis)
    );
  });

const showCreate = Command.make("create", showFlags, (input) =>
  sendSettings(input, "CreateShow")
).pipe(Command.withDescription("Create a show"));

const showUpdate = Command.make("update", showFlags, (input) =>
  sendSettings(input, "UpdateShow")
).pipe(
  Command.withDescription(
    "Replace a show's settings; the next release renders them"
  )
);

const mediaPut = Command.make(
  "put",
  {
    url,
    token,
    slug,
    file: Argument.Path("file", { pathType: "file", mustExist: true }),
    key: Flag.String("key").pipe(
      Flag.optional,
      Flag.withDescription("Media key (default the file name)")
    ),
    type: Flag.String("type").pipe(Flag.optional),
  },
  (input) =>
    Effect.gen(function* mediaPutCommand() {
      const type = Option.getOrElse(input.type, () => typeFor(input.file));

      if (type === undefined) {
        return yield* new BadInput({
          reason: "unknown-media-type",
          message: `pass --type for ${input.file}; its extension names no supported audio or image type`,
        });
      }

      const seconds = type.startsWith("audio/")
        ? yield* probeDuration(input.file)
        : Number.NaN;

      return yield* print(
        yield* putMedia(
          input,
          input.slug,
          input.file,
          Option.getOrUndefined(input.key),
          type,
          seconds > 0 ? Math.ceil(seconds) : null
        )
      );
    })
).pipe(Command.withDescription("Upload one immutable media file under 100 MB"));

const episodePut = Command.make(
  "put",
  {
    url,
    token,
    slug,
    id: Argument.String("episode-id"),
    title: Flag.String("title"),
    notes: Flag.String("notes"),
    audio: Flag.String("audio").pipe(
      Flag.withDescription("Media key of the uploaded audio")
    ),
    guid: Flag.String("guid").pipe(Flag.optional),
    duration: Flag.Int("duration").pipe(
      Flag.optional,
      Flag.withDescription(
        "Seconds (default: what ffprobe read from the file at media put)"
      )
    ),
    explicit: Flag.Boolean("explicit").pipe(Flag.withDefault(false)),
    episodeType: Flag.Literals("episode-type", [
      "full",
      "trailer",
      "bonus",
    ]).pipe(Flag.withDefault("full")),
  },
  (input) =>
    Effect.gen(function* episodePutCommand() {
      const media = yield* privateMedia(input, input.slug, input.audio);

      const duration = Option.getOrElse(input.duration, () => media.duration);

      if (duration === null || !(duration > 0)) {
        return yield* new BadInput({
          reason: "missing-duration",
          message: `pass --duration; no duration was recorded when ${input.audio} was uploaded`,
        });
      }

      const episode = {
        id: input.id,
        guid: Option.getOrElse(
          input.guid,
          () => `ratcast:${input.slug}:${input.id}`
        ),
        title: input.title,
        notes: input.notes,
        audioKey: input.audio,
        audioType: media.type,
        length: media.length,
        duration,
        explicit: input.explicit,
        type: input.episodeType,
      };

      return yield* print(
        yield* sendCommand(input, "PutEpisode", input.slug, { episode })
      );
    })
).pipe(Command.withDescription("Add or replace an episode draft"));

const parseInstant = (value: string) =>
  /^\d+$/u.test(value)
    ? Option.some(Number(value))
    : DateTime.make(value).pipe(Option.map(DateTime.toEpochMillis));

const publish = Command.make(
  "publish",
  {
    url,
    token,
    slug,
    releaseId: Argument.String("release-id"),
    acceptAgentEdits: Flag.Boolean("accept-agent-edits").pipe(
      Flag.withDefault(false)
    ),
    prepared: Flag.Boolean("prepared").pipe(Flag.withDefault(false)),
    at: Flag.String("at").pipe(
      Flag.optional,
      Flag.withDescription("Schedule for an ISO time or epoch milliseconds")
    ),
  },
  (input) =>
    Effect.gen(function* publishCommand() {
      const review = input.acceptAgentEdits ? { acceptAgentEdits: true } : {};

      if (Option.isNone(input.at)) {
        return yield* print(
          yield* sendCommand(
            input,
            "Publish",
            input.slug,
            input.prepared
              ? { releaseId: input.releaseId, prepared: true }
              : { releaseId: input.releaseId, ...review }
          )
        );
      }

      if (input.prepared) {
        return yield* new BadInput({
          reason: "incompatible-schedule",
          message:
            "--prepared promotes a frozen release now; it cannot be combined with --at.",
        });
      }

      const dueAt = parseInstant(input.at.value);

      if (Option.isNone(dueAt)) {
        return yield* new BadInput({
          reason: "invalid-schedule",
          message: `--at ${input.at.value} is not an ISO time or epoch milliseconds`,
        });
      }

      return yield* print(
        yield* sendCommand(input, "SchedulePublish", input.slug, {
          releaseId: input.releaseId,
          dueAt: dueAt.value,
          ...review,
        })
      );
    })
).pipe(Command.withDescription("Publish now, or schedule with --at"));

const ReleaseRounds = Schema.Struct({
  releases: Schema.Array(
    Schema.Struct({ releaseId: Schema.String, round: Schema.Int })
  ),
});

const decodeRounds = Schema.decodeUnknownEffect(ReleaseRounds);

const releaseArgs = {
  url,
  token,
  slug,
  releaseId: Argument.String("release-id"),
};

const releaseCommand = (
  name: string,
  operation: "PrepareRelease" | "Discard" | "CancelSchedule",
  description: string
) =>
  Command.make(name, releaseArgs, (input) =>
    sendCommand(input, operation, input.slug, {
      releaseId: input.releaseId,
    }).pipe(Effect.flatMap(print))
  ).pipe(Command.withDescription(description));

const episodeArgs = {
  url,
  token,
  slug,
  episodeId: Argument.String("episode-id"),
};

const discardAgentEdit = Command.make(
  "discard-agent-edit",
  episodeArgs,
  (input) =>
    Effect.gen(function* discardEdit() {
      const at = yield* Clock.currentTimeMillis;
      const args = { episodeId: input.episodeId };

      return yield* print(
        yield* sendCommand(input, "DiscardAgentEdit", input.slug, args, {
          ...args,
          at,
        })
      );
    })
);

const correct = Command.make(
  "correct",
  {
    ...episodeArgs,
    title: Flag.String("title").pipe(Flag.optional),
    notes: Flag.String("notes").pipe(Flag.optional),
    chapters: Flag.String("chapters").pipe(
      Flag.optional,
      Flag.withDescription("Uploaded chapters JSON key, or 'none' to remove")
    ),
    explicit: Flag.Literals("explicit", ["true", "false"]).pipe(
      Flag.optional,
      Flag.withDescription(
        "Set the episode explicit rating on the next release"
      )
    ),
  },
  (input) =>
    Effect.gen(function* correctEpisode() {
      const correction = {
        ...Option.match(input.title, {
          onNone: () => ({}),
          onSome: (title) => ({ title }),
        }),
        ...Option.match(input.notes, {
          onNone: () => ({}),
          onSome: (notes) => ({ notes }),
        }),
        ...Option.match(input.chapters, {
          onNone: () => ({}),
          onSome: (key) => ({ chaptersKey: key === "none" ? null : key }),
        }),
        ...Option.match(input.explicit, {
          onNone: () => ({}),
          onSome: (value) => ({ explicit: value === "true" }),
        }),
      };

      if (Object.keys(correction).length === 0) {
        return yield* new BadInput({
          reason: "empty-correction",
          message:
            "Supply --title, --notes, --chapters or --explicit <true|false>.",
        });
      }

      return yield* sendCommand(
        input,
        "CorrectEpisode",
        input.slug,
        { episodeId: input.episodeId, correction },
        {
          episodeId: input.episodeId,
          correction,
          at: yield* Clock.currentTimeMillis,
        }
      ).pipe(Effect.flatMap(print));
    })
);

const withdraw = Command.make("withdraw", episodeArgs, (input) =>
  sendCommand(input, "WithdrawEpisode", input.slug, {
    episodeId: input.episodeId,
  }).pipe(Effect.flatMap(print))
);

const grantIssue = Command.make(
  "issue",
  {
    url,
    token,
    label: Flag.String("label"),
    shows: Flag.String("show").pipe(Flag.atLeast(1)),
    actions: Flag.Literals("action", [
      "read",
      "prepare",
      "schedule-cancel",
    ]).pipe(Flag.atLeast(1)),
    expires: Flag.String("expires").pipe(
      Flag.withDescription("Expiry as ISO time or epoch milliseconds")
    ),
  },
  (input) =>
    Effect.gen(function* issueGrant() {
      const expiresAt = parseInstant(input.expires);

      if (Option.isNone(expiresAt)) {
        return yield* new BadInput({
          reason: "grant-expiry",
          message: "Supply a valid --expires value.",
        });
      }

      return yield* manageGrant(input, {
        issue: {
          label: input.label,
          shows: input.shows,
          actions: input.actions,
          expiresAt: expiresAt.value,
        },
      }).pipe(Effect.flatMap(print));
    })
).pipe(
  Command.withDescription("Issue an agent grant; stdout shows its bearer once")
);

const grantList = Command.make("list", { url, token }, (input) =>
  manageGrant(input, { list: true }).pipe(Effect.flatMap(print))
);

const grantRevoke = Command.make(
  "revoke",
  { url, token, id: Argument.String("grant-id") },
  (input) =>
    manageGrant(input, { revoke: input.id }).pipe(Effect.flatMap(print))
);

const redrive = Command.make("redrive", releaseArgs, (input) =>
  Effect.gen(function* redriveCommand() {
    const { releases } = yield* decodeRounds(
      yield* showStatus(input, input.slug)
    ).pipe(
      Effect.tapError(Effect.logError),
      Effect.mapError(
        () =>
          new BadInput({
            reason: "missing-releases",
            message: "ShowStatus did not list releases",
          })
      )
    );

    const round =
      releases.find((release) => release.releaseId === input.releaseId)
        ?.round ?? 0;

    return yield* print(
      yield* sendCommand(
        input,
        "Redrive",
        input.slug,
        { releaseId: input.releaseId },
        { releaseId: input.releaseId, round }
      )
    );
  })
).pipe(
  Command.withDescription(
    "Start a fresh publish round for an exhausted release"
  )
);

const abandon = Command.make(
  "abandon",
  {
    ...releaseArgs,
    stuckPending: Flag.Boolean("stuck-pending").pipe(Flag.withDefault(false)),
  },
  (input) =>
    sendCommand(input, "Abandon", input.slug, {
      releaseId: input.releaseId,
      stuckPending: input.stuckPending,
    }).pipe(Effect.flatMap(print))
).pipe(
  Command.withDescription(
    "Give up on an exhausted release so later ones can publish"
  )
);

const status = Command.make("status", { url, token, slug }, (input) =>
  showStatus(input, input.slug).pipe(Effect.flatMap(print))
).pipe(
  Command.withDescription("Show releases, schedules and the live generation")
);

const stats = Command.make(
  "stats",
  {
    url,
    token,
    slug,
    from: Flag.String("from").pipe(Flag.optional),
    to: Flag.String("to").pipe(Flag.optional),
    by: Flag.Literals("by", [
      "episode",
      "day",
      "app",
      "device",
      "country",
    ]).pipe(Flag.withDefault("day")),
  },
  (input) => {
    const params = new URLSearchParams({ by: input.by });

    if (Option.isSome(input.from)) {
      params.set("from", input.from.value);
    }

    if (Option.isSome(input.to)) {
      params.set("to", input.to.value);
    }

    return statsReport(input, input.slug, params).pipe(Effect.flatMap(print));
  }
).pipe(
  Command.withDescription("Report downloads for a show (inclusive UTC dates)")
);

const statsRefreshAgents = Command.make(
  "stats-refresh-agents",
  { sha: Argument.String("commit-sha") },
  ({ sha }) => refreshAgentSnapshot(sha).pipe(Effect.flatMap(print))
).pipe(
  Command.withDescription(
    "Print a validated OPAWG snapshot from a pinned commit"
  )
);

const reconcileCommand = Command.make("reconcile", { url, token }, (input) =>
  reconcile(input).pipe(Effect.flatMap(print))
).pipe(Command.withDescription("Run one reconciler tick now"));

const verify = Command.make(
  "verify",
  {
    base: Argument.String("base-url"),
    slug,
  },
  ({ base, slug: show }) => verifyFeed(base, show).pipe(Effect.flatMap(print))
).pipe(
  Command.withDescription(
    "Signed out: check the feed and same-origin media, range requests, and Apple cover dimensions"
  )
);

const fixtures = Command.make(
  "fixtures",
  {
    out: Flag.String("out").pipe(
      Flag.withFallbackConfig(
        Config.String("TMPDIR").pipe(
          Config.map((directory) => `${trimBase(directory)}/ratcast-fixtures`)
        )
      ),
      Flag.withDescription(
        "Directory for tone.mp3 and cover.png (default $TMPDIR/ratcast-fixtures)"
      )
    ),
  },
  ({ out }) =>
    Effect.gen(function* fixturesCommand() {
      const path = yield* Path.Path;

      yield* print(yield* writeFixtures(path.resolve(out)));
    })
).pipe(
  Command.withDescription(
    "Make a 30-second 440 Hz tone MP3 and a 1400x1400 PNG cover"
  )
);

const importCommand = Command.make(
  "import",
  {
    url,
    token,
    show: Flag.String("show"),
    bundles: Argument.String("bundle-dir").pipe(Argument.variadic({ min: 1 })),
    titleWithGuest: Flag.Boolean("title-with-guest").pipe(
      Flag.withDefault(false)
    ),
    overwriteCorrections: Flag.Boolean("overwrite-corrections").pipe(
      Flag.withDefault(false)
    ),
    yes: Flag.Boolean("yes").pipe(Flag.withDefault(false)),
  },
  importBundles
).pipe(Command.withDescription("Plan or import episode bundles as drafts"));

const backup = Command.make(
  "backup",
  { url, token, slug, dir: Argument.String("dir") },
  backupShow
);

const restore = Command.make(
  "restore",
  { url: Flag.String("to"), token, dir: Argument.String("dir") },
  restoreShow
);

export const rootCommand = Command.make("ratcast").pipe(
  Command.withDescription("Operate a Ratcast Worker"),
  Command.withSubcommands([
    Command.make("show").pipe(
      Command.withDescription("Manage shows"),
      Command.withSubcommands([showCreate, showUpdate])
    ),
    Command.make("media").pipe(
      Command.withDescription("Upload media"),
      Command.withSubcommands([mediaPut])
    ),
    Command.make("episode").pipe(
      Command.withDescription("Manage episode drafts"),
      Command.withSubcommands([episodePut, correct, withdraw, discardAgentEdit])
    ),
    Command.make("grant").pipe(
      Command.withSubcommands([grantIssue, grantList, grantRevoke])
    ),
    Command.make("release").pipe(
      Command.withSubcommands([
        releaseCommand(
          "prepare",
          "PrepareRelease",
          "Freeze a release without publishing"
        ),
        releaseCommand("discard", "Discard", "Discard a prepared release"),
      ])
    ),
    Command.make("schedule").pipe(
      Command.withSubcommands([
        releaseCommand(
          "cancel",
          "CancelSchedule",
          "Cancel a waiting schedule before activation"
        ),
      ])
    ),
    publish,
    redrive,
    abandon,
    status,
    stats,
    statsRefreshAgents,
    reconcileCommand,
    verify,
    importCommand,
    wiki,
    video,
    uploadReader,
    backup,
    restore,
    fixtures,
  ])
);

export const runRatcast = Command.runWith(rootCommand, { version: VERSION });
