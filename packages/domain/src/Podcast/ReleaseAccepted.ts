import * as Domain from "@alchemy.run/domain";

import { ReleaseId, Snapshot } from "./Values.ts";

export class ReleaseAccepted extends Domain.Event("ReleaseAccepted", {
  releaseId: ReleaseId,
  snapshot: Snapshot,
}) {}
