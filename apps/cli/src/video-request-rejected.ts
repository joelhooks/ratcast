import * as Schema from "effect/Schema";

export class VideoRequestRejected extends Schema.TaggedError<
  VideoRequestRejected,
  { readonly brand: unique symbol }
>()("VideoRequestRejected", {
  operation: Schema.String,
  status: Schema.Int,
}) {
  override get message() {
    return `Video service refused ${this.operation} with HTTP ${this.status}.`;
  }
}
