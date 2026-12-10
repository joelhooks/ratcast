import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { ShowSlug } from "../Podcast/Podcast.id.ts";
import { PublicBase } from "../Podcast/Values.ts";

export class Announce extends Domain.ExternalSystem(
  "Announce",
  {
    committed: {
      args: { slug: ShowSlug, generation: Schema.Int, publicBase: PublicBase },
      success: { delivered: Schema.Array(Schema.String) },
    },
  },
  {
    description:
      "Attempt feed update delivery. A missed notification remains retryable and cannot change a release.",
  }
) {}
