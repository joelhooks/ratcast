import * as Schema from "effect/Schema";

export class ObjectStoreUnavailable extends Schema.TaggedError<
  ObjectStoreUnavailable,
  { readonly brand: unique symbol }
>()("ObjectStoreUnavailable", { message: Schema.String }) {}

export class MediaUnverified extends Schema.TaggedError<
  MediaUnverified,
  { readonly brand: unique symbol }
>()("MediaUnverified", { key: Schema.String, message: Schema.String }) {}

export class FeedMismatch extends Schema.TaggedError<
  FeedMismatch,
  { readonly brand: unique symbol }
>()("FeedMismatch", { generation: Schema.Int, message: Schema.String }) {}
