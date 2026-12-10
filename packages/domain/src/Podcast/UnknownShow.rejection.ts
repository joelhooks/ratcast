import * as Domain from "@alchemy.run/domain";

export class UnknownShow extends Domain.Rejection(
  "UnknownShow",
  {},
  {
    httpApiStatus: 404,
    description: "Create the show with CreateShow before sending this command.",
  }
) {}
