import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { ShowSlug } from "../Podcast/Podcast.id.ts";
import { MediaKey, Snapshot } from "../Podcast/Values.ts";
import {
  FeedMismatch,
  MediaUnverified,
  ObjectStoreUnavailable,
} from "./PublishFailure.ts";

export class ReleaseObjects extends Domain.ExternalSystem(
  "ReleaseObjects",
  {
    verifyMedia: {
      args: {
        show: ShowSlug,
        key: MediaKey,
        length: Schema.NullOr(Schema.Int),
        types: Schema.Array(Schema.String),
      },
      success: { size: Schema.Int },
      error: [ObjectStoreUnavailable, MediaUnverified],
    },
    headFeed: {
      args: { snapshot: Snapshot },
      success: { present: Schema.Boolean },
      error: [ObjectStoreUnavailable, FeedMismatch],
    },
    putFeed: {
      args: { snapshot: Snapshot },
      success: { written: Schema.Boolean },
      error: ObjectStoreUnavailable,
    },
  },
  {
    description:
      "The private bucket as the publish saga sees it: HEAD-verify media, and write one immutable feed object per generation.",
  }
) {}
