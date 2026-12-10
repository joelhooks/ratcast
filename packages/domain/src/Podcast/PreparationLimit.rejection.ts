import * as Domain from "@alchemy.run/domain";

export class PreparationLimit extends Domain.Rejection(
  "PreparationLimit",
  {},
  {
    httpApiStatus: 409,
    description:
      "Discard an open preparation before creating another (limit: five).",
  }
) {}
