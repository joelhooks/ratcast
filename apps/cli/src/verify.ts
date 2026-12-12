import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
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
  readonly imageUrls: readonly string[];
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

const ImageElement = Schema.Struct({ "@_href": Schema.String });

const People = Schema.Array(Element);

const RssImage = Schema.Struct({ url: Schema.String });

const Items = Schema.Array(Element);

const imageUrls = (element: typeof Element.Type) => [
  ...(Schema.is(ImageElement)(element["itunes:image"])
    ? [element["itunes:image"]["@_href"]]
    : []),
  ...(Schema.is(RssImage)(element.image) ? [element.image.url] : []),
  ...(Schema.is(People)(element["podcast:person"])
    ? element["podcast:person"]
    : []
  ).flatMap((person) =>
    Schema.is(Schema.String)(person["@_img"]) ? [person["@_img"]] : []
  ),
];

const EnclosureElement = Schema.Struct({
  enclosure: Schema.Struct({
    "@_url": Schema.String,
    "@_length": Schema.String,
    "@_type": Schema.String,
  }),
});

const decodeDocument = Schema.decodeUnknownOption(Document);

const decodeEnclosure = Schema.decodeUnknownOption(EnclosureElement);

const parser = new XMLParser({
  attributeNamePrefix: "@_",
  ignoreAttributes: false,
  isArray: (name) => name === "item" || name === "podcast:person",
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
  imageUrls: [],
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

  const cover = channel["itunes:image"];
  const image = Schema.is(ImageElement)(cover) ? cover["@_href"] : null;
  const items = Schema.is(Items)(channel.item) ? channel.item : [];
  const checked = items.map(enclosureOf);

  return {
    problems: [
      ...missing(channel, appleChannelTags, "the channel"),
      ...missing(channel, ratcastChannelTags, "the channel"),
      ...(image === null ? ["the channel has no usable iTunes cover URL"] : []),
      ...(items.length === 0 ? ["the channel has no items"] : []),
      ...items.flatMap((item, index) =>
        missing(item, appleItemTags, `item ${index + 1}`)
      ),
      ...checked.flatMap((entry) => entry.problems),
    ],
    enclosures: checked.flatMap((entry) => entry.enclosures),
    image,
    imageUrls: [...new Set([channel, ...items].flatMap(imageUrls))],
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

const mediaType = (response: HttpClientResponse.HttpClientResponse) =>
  response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();

const rangeGet = (url: string, range: string) =>
  HttpClientRequest.get(url).pipe(HttpClientRequest.setHeader("range", range));

const firstBytes = (response: HttpClientResponse.HttpClientResponse) =>
  response.stream.pipe(
    Stream.filter((chunk) => chunk.byteLength > 0),
    Stream.runHead
  );

const coverProbe = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      streams: Schema.Array(
        Schema.Struct({
          codec_name: Schema.String,
          width: Schema.Number,
          height: Schema.Number,
        })
      ),
    })
  )
);

const checkImage = Effect.fn("Ratcast.checkImage")(function* checkImage(
  url: string,
  cover: boolean
) {
  const client = HttpClient.withScope(yield* HttpClient.HttpClient);

  const image = yield* client.execute(
    rangeGet(url, cover ? "bytes=0-" : "bytes=0-0")
  );

  const label = `${cover ? "cover" : "image"} ${url}`;

  if (image.status !== 200 && image.status !== 206) {
    return [`Range GET for ${label} answered ${image.status}, not 200 or 206`];
  }

  const type = mediaType(image);

  if (!cover) {
    const first = yield* firstBytes(image);

    return type?.startsWith("image/") === true && Option.isSome(first)
      ? []
      : [`${label} did not return image bytes`];
  }

  if (type !== "image/jpeg" && type !== "image/png") {
    return [`${label} is ${type ?? "missing a content type"}, not JPEG or PNG`];
  }

  const stdin = image.stream.pipe(
    Stream.mapError((cause) =>
      // @effect-diagnostics-next-line unstableApiUsage:off -- The pinned process API requires a PlatformError on piped stdin.
      PlatformError.badArgument({
        module: "ChildProcess",
        method: "stdin",
        cause,
      })
    )
  );

  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const output = yield* spawner
    .string(
      ChildProcess.make(
        "ffprobe",
        [
          "-v",
          "error",
          "-protocol_whitelist",
          "pipe",
          "-select_streams",
          "v:0",
          "-show_entries",
          "stream=codec_name,width,height",
          "-of",
          "json",
          "pipe:0",
        ],
        { stdin }
      )
    )
    .pipe(Effect.orElseSucceed(() => ""));

  const probe = Option.getOrUndefined(coverProbe(output))?.streams[0];

  if (probe?.codec_name !== (type === "image/jpeg" ? "mjpeg" : "png")) {
    return [`ffprobe could not read a matching JPEG or PNG from ${label}`];
  }

  if (
    probe.width !== probe.height ||
    probe.width < 1400 ||
    probe.width > 3000
  ) {
    return [
      `${label} is ${probe.width}×${probe.height}; expected a square between 1400 and 3000 px`,
    ];
  }

  return [];
}, Effect.scoped);

const checkEnclosure = Effect.fn("Ratcast.checkEnclosure")(
  function* checkEnclosure(enclosure: Enclosure) {
    const client = HttpClient.withScope(yield* HttpClient.HttpClient);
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

    const expected = `bytes 0-${last}/${enclosure.length}`;

    if (part.status === 200) {
      if (Option.isNone(yield* firstBytes(part))) {
        problems.push(`Range GET for ${enclosure.url} returned no bytes`);
      }
    } else if (
      part.status === 206 &&
      part.headers["content-range"] === expected
    ) {
      const count = yield* part.stream.pipe(
        Stream.mapAccum(
          () => 0,
          (size, bytes) => {
            const next = size + bytes.byteLength;

            return [next, [next]];
          }
        ),
        Stream.takeUntil((size) => size > last + 1),
        Stream.runLast
      );

      if (Option.getOrElse(count, () => 0) !== last + 1) {
        problems.push(
          `Range for ${enclosure.url} did not return ${last + 1} bytes`
        );
      }
    } else {
      problems.push(
        `Range for ${enclosure.url} answered ${part.status} ${part.headers["content-range"]}, not 200 or 206 ${expected}`
      );
    }

    const duration =
      problems.length === 0 ? yield* probeDuration(enclosure.url) : 0;

    if (problems.length === 0 && !(duration > 0)) {
      problems.push(`ffprobe could not read a duration from ${enclosure.url}`);
    }

    return { problems, duration };
  },
  Effect.scoped
);

export const verifyFeed = Effect.fn("Ratcast.verifyFeed")(
  function* verifyFeed(base: string, slug: string) {
    const client = yield* HttpClient.HttpClient;
    const url = feedAddress(base, slug);
    const target = new URL(url);

    const sameOrigin = (media: string) => {
      if (!URL.canParse(media)) {
        return false;
      }

      const address = new URL(media);

      return (
        address.protocol === target.protocol &&
        address.origin === target.origin &&
        address.username === "" &&
        address.password === ""
      );
    };

    const response = yield* client.execute(HttpClientRequest.get(url));
    const problems: string[] = [];

    if (response.status !== 200) {
      problems.push(`GET ${url} answered ${response.status}`);
    }

    if (mediaType(response) !== "application/rss+xml") {
      problems.push(
        `the feed type is ${response.headers["content-type"]}, not application/rss+xml`
      );
    }

    if (problems.length > 0) {
      return yield* new VerifyFailed({
        message: problems.join("; "),
        problems,
      });
    }

    const check = checkFeedXml(yield* response.text);
    problems.push(...check.problems);

    const localEnclosures = check.enclosures.filter((enclosure, index) => {
      if (sameOrigin(enclosure.url)) {
        return true;
      }

      problems.push(`enclosure ${index + 1} must use ${target.origin}`);

      return false;
    });

    const localImages = check.imageUrls.filter((image, index) => {
      if (sameOrigin(image)) {
        return true;
      }

      problems.push(`image ${index + 1} must use ${target.origin}`);

      return false;
    });

    const enclosures = yield* Effect.all(localEnclosures.map(checkEnclosure));
    problems.push(...enclosures.flatMap((entry) => entry.problems));

    const images = yield* Effect.all(
      localImages.map((image) => checkImage(image, image === check.image))
    );

    problems.push(...images.flat());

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
  },
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" })
);
