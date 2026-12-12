import {
  EntrySchema as Entry,
  PageSchema as Page,
} from "@ratcast/reader/Types";
import * as Schema from "effect/Schema";
import { UiSchema } from "effect/ui";

export const ReaderProps = Schema.Struct({
  page: Page,
  title: Schema.String,
  author: Schema.String,
  language: Schema.String,
  rss: Schema.String,
  cover: Schema.String,
  md: Schema.String,
  json: Schema.String,
  sourceRepo: Schema.optional(Schema.String),
  listen: Schema.Array(
    Schema.Struct({ label: Schema.String, url: Schema.String })
  ),
  guests: Schema.Record(Schema.String, Schema.Array(Entry)),
  featured: Schema.optional(Entry),
});

export type Props = typeof ReaderProps.Type;

export const Intent = Schema.TaggedUnion({
  Idle: {},
  Start: {},
  Switch: {},
  Seek: { seconds: Schema.Finite },
});

export const Request = Schema.Struct({ sequence: Schema.Int, intent: Intent });

export const Surface = Schema.Literals(["Poster", "Video", "Audio"]);

export const ReaderModel = Schema.Struct({
  request: Request,
  surface: Surface,
  notice: Schema.String,
  position: Schema.Finite,
  mounted: Schema.Boolean,
});

export type State = typeof ReaderModel.Type;

export const Message = UiSchema.TaggedEnum({
  ClickedPlay: {},
  ClickedMode: {},
  ClickedTime: { seconds: Schema.Finite },
  ChangedSurface: { surface: Surface, notice: Schema.String },
  ChangedPosition: { position: Schema.Finite },
});

export type ReaderEvent = typeof Message.Type;

export const initial = (page: typeof Page.Type): State => ({
  request: { sequence: 0, intent: Intent.cases.Idle.make({}) },
  surface:
    page.kind === "episode" && page.recordings[0]?.watch ? "Poster" : "Audio",
  notice: "",
  mounted: false,
  position: -1,
});

export const update = (model: State, message: ReaderEvent): State => {
  const request = (intent: typeof Intent.Type) => ({
    ...model,
    request: { sequence: model.request.sequence + 1, intent },
  });

  return Message.match(message, {
    ClickedPlay: () => request(Intent.cases.Start.make({})),
    ClickedMode: () => request(Intent.cases.Switch.make({})),
    ClickedTime: ({ seconds }) => request(Intent.cases.Seek.make({ seconds })),
    ChangedSurface: ({ surface, notice }) => ({
      ...model,
      mounted: true,
      surface,
      notice,
    }),
    ChangedPosition: ({ position }) => ({ ...model, position }),
  });
};
