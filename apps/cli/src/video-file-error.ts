import * as Schema from "effect/Schema";

export class VideoFileError extends Schema.TaggedError<
  VideoFileError,
  { readonly brand: unique symbol }
>()("VideoFileError", {
  file: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message() {
    return `Expected a readable, nonempty MP4 file at ${this.file}.`;
  }
}
