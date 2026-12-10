import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";

export const podcastNamespace = "ead4c236-bf58-58c6-a2c6-a6b28d128cb6";

const encoder = new TextEncoder();

const bytesOf = (uuid: string) =>
  Uint8Array.from(uuid.replaceAll("-", "").match(/../gu) ?? [], (pair) =>
    Number.parseInt(pair, 16)
  );

const format = (hex: string) =>
  [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");

const setVersion = (hex: string) => {
  const bytes = bytesOf(hex.slice(0, 32));
  bytes[6] = ((bytes[6] ?? 0) % 16) + 0x50;
  bytes[8] = ((bytes[8] ?? 0) % 64) + 0x80;

  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    ""
  );
};

export const uuidV5 = Effect.fn("Ratcast.uuidV5")(function* uuidV5(
  namespace: string,
  name: string
) {
  const digest = yield* Digest.Digest;
  const space = bytesOf(namespace);
  const text = encoder.encode(name);
  const input = new Uint8Array(space.length + text.length);
  input.set(space);
  input.set(text, space.length);

  return format(setVersion(yield* digest.digestHex(Digest.sha1, input)));
});

export const trimBase = (base: string) => base.replace(/\/+$/u, "");

export const feedAddress = (publicBase: string, slug: string) =>
  `${trimBase(publicBase)}/shows/${slug}/feed.xml`;

export const mediaAddress = (publicBase: string, slug: string, key: string) =>
  `${trimBase(publicBase)}/media/${slug}/${key}`;

export const podcastGuid = (feedUrl: string) =>
  uuidV5(
    podcastNamespace,
    feedUrl.replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "").replace(/\/+$/u, "")
  );

export const sha256Hex = Effect.fn("Ratcast.sha256Hex")(function* sha256Hex(
  text: string
) {
  const digest = yield* Digest.Digest;

  return yield* digest.digestHex(Digest.sha256, encoder.encode(text));
});
