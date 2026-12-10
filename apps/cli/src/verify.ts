import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import { XMLParser } from "fast-xml-parser";
import { SaxesParser } from "saxes";

import { feedAddress } from "./guid.ts";

export const appleChannelTags = [
  "title",
  "description",
  "language",
  "itunes:image",
  "itunes:category",
  "itunes:explicit",
] as const;

export const ratcastChannelTags = [
  "link",
  "itunes:author",
  "itunes:owner",
  "itunes:type",
  "atom:link",
  "podcast:guid",
  "podcast:locked",
] as const;

export const appleItemTags = ["title", "enclosure", "guid", "pubDate"] as const;

export interface Enclosure {
  readonly url: string;
  readonly length: number;
  readonly type: string;
}

export interface FeedCheck {
  readonly problems: readonly string[];
  readonly enclosures: readonly Enclosure[];
  readonly image: string | null;
  readonly items: number;
}

export class VerifyFailed extends Schema.TaggedError<
  VerifyFailed,
  { readonly brand: unique symbol }
>()("VerifyFailed", {
  message: Schema.String,
  problems: Schema.Array(Schema.String),
}) {}

const Element = Schema.Record(Schema.String, Schema.Unknown);

const Document = Schema.Struct({
  rss: Schema.Struct({ "@_version": Schema.Literal("2.0"), channel: Element }),
});

const Channel = Schema.Struct({
  item: Schema.optional(Schema.Array(Element)),
  "itunes:image": Schema.optional(Schema.Struct({ "@_href": Schema.String })),
});

const EnclosureElement = Schema.Struct({
  enclosure: Schema.Struct({
    "@_url": Schema.String,
    "@_length": Schema.String,
    "@_type": Schema.String,
  }),
});

const decodeDocument = Schema.decodeUnknownOption(Document);

const decodeChannel = Schema.decodeUnknownOption(Channel);

const decodeEnclosure = Schema.decodeUnknownOption(EnclosureElement);

const parser = new XMLParser({
  attributeNamePrefix: "@_",
  ignoreAttributes: false,
  isArray: (name) => name === "item",
  parseAttributeValue: false,
  parseTagValue: false,
});

const wellFormed = (xml: string) => {
  const problems: string[] = [];
  const sax = new SaxesParser();

  sax.on("error", (error) => {
    problems.push(error.message);
  });
  sax.write(xml).close();

  return problems;
};

const missing = (
  element: typeof Element.Type,
  tags: readonly string[],
  where: string
) =>
  tags.flatMap((tag) =>
    Object.hasOwn(element, tag) ? [] : [`${where} lacks <${tag}>`]
  );

const enclosureOf = (item: typeof Element.Type, index: number) =>
  Option.match(decodeEnclosure(item), {
    onNone: () => ({
      problems: [`item ${index + 1} has no complete enclosure`],
      enclosures: [],
    }),
    onSome: ({ enclosure }) => {
      const length = Number(enclosure["@_length"]);

      return Number.isInteger(length) && length > 0
        ? {
            problems: [],
            enclosures: [
              { url: enclosure["@_url"], length, type: enclosure["@_type"] },
            ],
          }
        : {
            problems: [`item ${index + 1} has enclosure length ${length}`],
            enclosures: [],
          };
    },
  });

const empty = (problem: string): FeedCheck => ({
  problems: [problem],
  enclosures: [],
  image: null,
  items: 0,
});

export const checkFeedXml = (xml: string): FeedCheck => {
  const malformed = wellFormed(xml);

  if (malformed.length > 0) {
    return empty(`the feed is not well-formed XML: ${malformed.join("; ")}`);
  }

  const document = decodeDocument(parser.parse(xml));

  if (Option.isNone(document)) {
    return empty("the document is not an RSS 2.0 channel");
  }

  const { channel } = document.value.rss;

  const known = Option.getOrElse(decodeChannel(channel), () => ({
    item: undefined,
    "itunes:image": undefined,
  }));

  const items = known.item ?? [];
  const checked = items.map(enclosureOf);

  return {
    problems: [
      ...missing(channel, appleChannelTags, "the channel"),
      ...missing(channel, ratcastChannelTags, "the channel"),
      ...(items.length === 0 ? ["the channel has no items"] : []),
      ...items.flatMap((item, index) =>
        missing(item, appleItemTags, `item ${index + 1}`)
      ),
      ...checked.flatMap((entry) => entry.problems),
    ],
    enclosures: checked.flatMap((entry) => entry.enclosures),
    image: known["itunes:image"]?.["@_href"] ?? null,
    items: items.length,
  };
};

export const probeDuration = Effect.fn("Ratcast.probeDuration")(
  function* probeDuration(url: string) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    const output = yield* spawner
      .string(
        ChildProcess.make("ffprobe", [
          "-v",
          "error",
          "-show_entries",
          "format=duration",
          "-of",
          "default=noprint_wrappers=1:nokey=1",
          url,
        ])
      )
      .pipe(Effect.orElseSucceed(() => ""));

    return Number(output.trim());
  }
);

const checkEnclosure = Effect.fn("Ratcast.checkEnclosure")(
  function* checkEnclosure(enclosure: Enclosure) {
    const client = yield* HttpClient.HttpClient;
    const problems: string[] = [];
    const head = yield* client.execute(HttpClientRequest.head(enclosure.url));

    if (head.status !== 200) {
      problems.push(`HEAD ${enclosure.url} answered ${head.status}`);
    }

    if (head.headers["content-length"] !== String(enclosure.length)) {
      problems.push(
        `HEAD length ${head.headers["content-length"]} is not the enclosure length ${enclosure.length}`
      );
    }

    if (head.headers["content-type"] !== enclosure.type) {
      problems.push(
        `HEAD type ${head.headers["content-type"]} is not the enclosure type ${enclosure.type}`
      );
    }

    if (head.headers["accept-ranges"] !== "bytes") {
      problems.push("the enclosure does not advertise Accept-Ranges: bytes");
    }

    const last = Math.min(1023, enclosure.length - 1);

    const part = yield* client.execute(
      HttpClientRequest.get(enclosure.url).pipe(
        HttpClientRequest.setHeader("range", "bytes=0-1023")
      )
    );

    const bytes = yield* part.arrayBuffer;
    const expected = `bytes 0-${last}/${enclosure.length}`;

    if (part.status !== 206 || part.headers["content-range"] !== expected) {
      problems.push(
        `Range bytes=0-1023 answered ${part.status} ${part.headers["content-range"]}, not 206 ${expected}`
      );
    }

    if (bytes.byteLength !== last + 1) {
      problems.push(
        `Range returned ${bytes.byteLength} bytes, not ${last + 1}`
      );
    }

    const duration = yield* probeDuration(enclosure.url);

    if (!(duration > 0)) {
      problems.push(`ffprobe could not read a duration from ${enclosure.url}`);
    }

    return { problems, duration };
  }
);

export const verifyFeed = Effect.fn("Ratcast.verifyFeed")(function* verifyFeed(
  base: string,
  slug: string
) {
  const client = yield* HttpClient.HttpClient;
  const url = feedAddress(base, slug);
  const response = yield* client.execute(HttpClientRequest.get(url));
  const xml = yield* response.text;
  const problems: string[] = [];

  if (response.status !== 200) {
    problems.push(`GET ${url} answered ${response.status}`);
  }

  if (
    !(response.headers["content-type"] ?? "").startsWith("application/rss+xml")
  ) {
    problems.push(
      `the feed type is ${response.headers["content-type"]}, not application/rss+xml`
    );
  }

  const check = checkFeedXml(xml);

  problems.push(...check.problems);

  const enclosures = yield* Effect.all(check.enclosures.map(checkEnclosure));

  problems.push(...enclosures.flatMap((entry) => entry.problems));

  if (check.image !== null) {
    const image = yield* client.execute(HttpClientRequest.head(check.image));

    if (
      image.status !== 200 ||
      !(image.headers["content-type"] ?? "").startsWith("image/")
    ) {
      problems.push(`the cover ${check.image} answered ${image.status}`);
    }
  }

  if (problems.length > 0) {
    return yield* new VerifyFailed({
      message: `verify found ${problems.length} problem(s): ${problems.join("; ")}`,
      problems,
    });
  }

  return {
    feed: url,
    items: check.items,
    generation: response.headers["x-ratcast-generation"] ?? null,
    enclosures: check.enclosures.map((enclosure, index) => ({
      ...enclosure,
      duration: enclosures[index]?.duration ?? null,
    })),
  };
});
