import { ShowSlug } from "@ratcast/domain/Podcast/Podcast.id";
import { Text, WebLink } from "@ratcast/domain/Podcast/Values";
import * as Config from "effect/Config";
import * as Schema from "effect/Schema";

export const showPageEnv = "RATCAST_SHOW_PAGE";

export const showPageOptions = {
  coverIcon: Schema.optional(
    Schema.Struct({
      cover: WebLink,
      data: Schema.String.check(
        Schema.isMaxLength(4096),
        Schema.isPattern(/^data:image\/webp;base64,UklGR[A-Za-z0-9+/]+={0,2}$/u)
      ),
    })
  ),
  sourceRepo: Schema.optional(
    WebLink.check(Schema.isPattern(/^https:\/\/github\.com\/[\w-]+\/[\w.-]+$/u))
  ),
  listenLinks: Schema.optional(
    Schema.Array(Schema.Struct({ label: Text(80), url: WebLink }))
  ),
  appleId: Schema.optional(
    Schema.String.check(Schema.isPattern(/^[1-9][0-9]*$/u))
  ),
};

export const ShowPageConfig = Schema.Struct({
  homeShow: ShowSlug,
  ...showPageOptions,
});

export const showPageConfig = Config.option(
  Config.schema(Schema.fromJsonString(ShowPageConfig), showPageEnv)
);
