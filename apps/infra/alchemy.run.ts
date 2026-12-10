import * as Effect from "effect/Effect";

import { readDeployment } from "../../deploy/config.ts";
import { ratcastStack } from "./stack.ts";

export default ratcastStack(await Effect.runPromise(readDeployment()));
