import { expect, layer } from "@effect/vitest";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";

import { podcastGuid, uuidV5 } from "../src/guid.ts";

layer(Digest.layerWebCrypto)("podcast guid", (it) => {
  it.effect(
    "derives the Podcasting 2.0 guid from the feed address without its scheme",
    () =>
      Effect.gen(function* derivesGuid() {
        expect(
          yield* podcastGuid("https://mp3s.nashownotes.com/pc20rss.xml")
        ).toBe("917393e3-1b1e-5cef-ace4-edaa54e1f810");
      })
  );

  it.effect("matches the RFC 9562 version 5 example", () =>
    Effect.gen(function* matchesRfc() {
      expect(
        yield* uuidV5("6ba7b810-9dad-11d1-80b4-00c04fd430c8", "www.example.com")
      ).toBe("2ed6657d-e927-568b-95e1-2665a8aea6a2");
    })
  );
});
