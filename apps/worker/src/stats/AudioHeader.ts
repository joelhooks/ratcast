import * as Effect from "effect/Effect";

export const maxAudioPrefix = 1024 * 1024;

const tagHeaderSize = 10;

const maxTags = 64;

const id3 = (bytes: Uint8Array) =>
  bytes[0] === 73 && bytes[1] === 68 && bytes[2] === 51;

const parseTag = (header: Uint8Array) => {
  const version = header[3] ?? 0;
  const flags = header[5] ?? 0;
  const sizeBytes = header.subarray(6, tagHeaderSize);
  const reserved = [0, 0, 64, 32, 16][version] ?? 0;

  if (
    header.length !== tagHeaderSize ||
    header[4] === 255 ||
    reserved === 0 ||
    flags % reserved !== 0 ||
    sizeBytes.some((byte) => byte >= 128)
  ) {
    return null;
  }

  return {
    bytes:
      tagHeaderSize + sizeBytes.reduce((size, byte) => size * 128 + byte, 0),
    footer: version === 4 && Math.floor(flags / 16) % 2 === 1,
  };
};

const matchesFooter = (header: Uint8Array, footer: Uint8Array) =>
  footer.length === tagHeaderSize &&
  footer[0] === 51 &&
  footer[1] === 68 &&
  footer[2] === 73 &&
  footer.subarray(3).every((byte, index) => byte === header[index + 3]);

const mpeg1Rates = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
];

const mpeg2Rates = [
  0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160,
];

const sampleRates = [44_100, 48_000, 32_000];

const infoMarker = (bytes: Uint8Array, at: number) =>
  (bytes[at] === 73 &&
    bytes[at + 1] === 110 &&
    bytes[at + 2] === 102 &&
    bytes[at + 3] === 111) ||
  (bytes[at] === 88 &&
    bytes[at + 1] === 105 &&
    bytes[at + 2] === 110 &&
    bytes[at + 3] === 103);

const sideInfoSize = (mpeg1: boolean, mono: boolean) =>
  mono ? 9 + (mpeg1 ? 8 : 0) : 17 + (mpeg1 ? 15 : 0);

const frame = (bytes: Uint8Array, at: number) => {
  if (bytes[at] !== 255) {
    return null;
  }

  const second = bytes[at + 1] ?? 0;
  const third = bytes[at + 2] ?? 0;
  const fourth = bytes[at + 3];
  const version = Math.floor(second / 8) % 4;
  const layer = Math.floor(second / 2) % 4;

  if (
    second < 224 ||
    version === 1 ||
    layer !== 1 ||
    fourth === undefined ||
    fourth % 4 === 2
  ) {
    return null;
  }

  const mpeg1 = version === 3;
  const kbps = (mpeg1 ? mpeg1Rates : mpeg2Rates)[Math.floor(third / 16)] ?? 0;
  const base = sampleRates[Math.floor(third / 4) % 4];

  if (kbps === 0 || base === undefined) {
    return null;
  }

  const rate = base / (version === 0 ? 4 : 4 - version);

  const length =
    Math.floor(((mpeg1 ? 144_000 : 72_000) * kbps) / rate) +
    (Math.floor(third / 2) % 2);

  const marker =
    at + 4 + (second % 2 === 0 ? 2 : 0) + sideInfoSize(mpeg1, fourth >= 192);

  const metadata =
    marker + 4 <= at + length &&
    at + length <= bytes.length &&
    infoMarker(bytes, marker);

  return { version, rate, kbps, length, metadata };
};

export const scanMpegAudio = (bytes: Uint8Array) => {
  for (let at = 0; at + 4 <= bytes.length; at += 1) {
    const first = frame(bytes, at);

    if (first === null) {
      continue;
    }

    if (first.metadata) {
      at += first.length - 1;
      continue;
    }

    const next = frame(bytes, at + first.length);

    if (
      next !== null &&
      !next.metadata &&
      next.version === first.version &&
      next.rate === first.rate &&
      next.kbps === first.kbps &&
      at + first.length + next.length <= bytes.length
    ) {
      return at;
    }
  }

  return null;
};

export const measureMp3 = <E, R>(
  size: number,
  read: (offset: number, length: number) => Effect.Effect<Uint8Array, E, R>
) =>
  Effect.gen(function* measureMp3Header() {
    let offset = 0;

    for (
      let tags = 0;
      tags <= maxTags && offset + tagHeaderSize <= size;
      tags += 1
    ) {
      const start = yield* read(offset, tagHeaderSize);

      if (!id3(start)) {
        const sample = yield* read(
          offset,
          Math.min(size - offset, maxAudioPrefix)
        );

        const audio = scanMpegAudio(sample);

        return audio === null ? null : offset + audio;
      }

      const tag = parseTag(start);

      if (tag === null || tags === maxTags) {
        return null;
      }

      offset += tag.bytes;

      if (offset + (tag.footer ? tagHeaderSize : 0) > size) {
        return null;
      }

      if (tag.footer) {
        const footer = yield* read(offset, tagHeaderSize);

        if (!matchesFooter(start, footer)) {
          return null;
        }

        offset += tagHeaderSize;
      }
    }

    return null;
  });
