import * as Schema from "effect/Schema";

export const ShowSlug = Schema.String.check(
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u)
).pipe(Schema.brand("Ratcast/ShowSlug"));
