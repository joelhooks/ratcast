import * as Domain from "@alchemy.run/domain";

export class EpisodeIdentityConflict extends Domain.Rejection(
  "EpisodeIdentityConflict",
  {},
  {
    httpApiStatus: 409,
    description: "Published GUIDs and enclosure URLs are immutable.",
  }
) {}
