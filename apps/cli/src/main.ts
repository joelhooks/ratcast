#!/usr/bin/env node

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";

import { runRatcast } from "./command.ts";

NodeRuntime.runMain(
  runRatcast(process.argv.slice(2)).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        FetchHttpClient.layer,
        Digest.layerWebCrypto
      )
    )
  )
);
