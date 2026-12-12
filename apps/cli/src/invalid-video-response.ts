import * as Schema from "effect/Schema";

export class InvalidVideoResponse extends Schema.TaggedError<
  InvalidVideoResponse,
  { readonly brand: unique symbol }
>()("InvalidVideoResponse", {
  operation: Schema.String,
  cause: Schema.optionalKey(Schema.Redacted(Schema.Unknown)),
}) {
  override get message() {
    return `Unexpected response for ${this.operation}.`;
  }
}
