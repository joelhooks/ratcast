import type { Deployment } from "./config.ts";

export default {
  accountId: "0".repeat(32),
  stateStoreName: "ratcast-example-state",
  workerName: "ratcast",
  bucketName: "ratcast-private",
  profile: "ratcast",
} satisfies Deployment;
