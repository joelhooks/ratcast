export const mediaPrefix = "media/";

export const showsPrefix = "shows/";

export const mediaObjectKey = (slug: string, key: string) =>
  `${mediaPrefix}${slug}/${key}`;

export const feedObjectKey = (slug: string, generation: number) =>
  `${showsPrefix}${slug}/feeds/${generation}.xml`;

export const feedContentType = "application/rss+xml";

export const immutableCache = "public, max-age=31536000, immutable";

export const feedCache = "public, max-age=60";
