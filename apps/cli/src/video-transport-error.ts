import * as Schema from "effect/Schema";

export class VideoTransportError extends Schema.TaggedError<
  VideoTransportError,
  { readonly brand: unique symbol }
>()("VideoTransportError", {
  operation: Schema.String,
  cause: Schema.optionalKey(Schema.Redacted(Schema.Unknown)),
}) {
  override get message() {
    return `Could not reach the video service for ${this.operation}.`;
  }
}
