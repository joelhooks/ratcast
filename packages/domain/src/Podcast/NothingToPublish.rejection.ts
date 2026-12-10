import * as Domain from "@alchemy.run/domain";

export class NothingToPublish extends Domain.Rejection(
  "NothingToPublish",
  {},
  {
    httpApiStatus: 409,
    description: "Put at least one episode before publishing.",
  }
) {}
