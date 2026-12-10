const weakMatches = (list: string, etag: string) => {
  if (list.trim() === "*") {
    return true;
  }

  const tokens = list.match(/(?:W\/)?"[!#-~\u0080-\u00FF]*"/gu) ?? [];

  return tokens.some((tag) => tag.replace(/^W\//u, "") === etag);
};

const httpDate =
  /^(?:[A-Z][a-z]{2,8}, [\dA-Za-z :-]+ GMT|[A-Z][a-z]{2} [A-Z][a-z]{2} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4})$/u;

const dateAt = (header: string | undefined) =>
  header === undefined || !httpDate.test(header)
    ? Number.NaN
    : Date.parse(header);

export const mediaConditions = (
  headers: Readonly<Record<string, string | undefined>>,
  etag: string,
  uploaded: Date,
  head: boolean
) => {
  const lastModified = uploaded.toUTCString();
  const modifiedAt = dateAt(lastModified);
  const noneMatch = headers["if-none-match"];

  const notModified =
    noneMatch === undefined
      ? dateAt(headers["if-modified-since"]) >= modifiedAt
      : weakMatches(noneMatch, etag);

  const ifRange = headers["if-range"];

  const rangeMatches =
    ifRange === undefined ||
    ifRange.trim() === etag ||
    dateAt(ifRange) === modifiedAt;

  return {
    lastModified,
    notModified,
    range: !head && rangeMatches ? headers.range : undefined,
  };
};
