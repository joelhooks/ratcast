import * as Domain from "@alchemy.run/domain";

export class ReleaseIdTaken extends Domain.Rejection(
  "ReleaseIdTaken",
  {},
  {
    httpApiStatus: 409,
    description:
      "This release id already names a release of another kind. Pick a new release id.",
  }
) {}
