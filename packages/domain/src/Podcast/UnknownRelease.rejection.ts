import * as Domain from "@alchemy.run/domain";

export class UnknownRelease extends Domain.Rejection(
  "UnknownRelease",
  {},
  {
    httpApiStatus: 404,
    description: "No release with this id exists on the show.",
  }
) {}
