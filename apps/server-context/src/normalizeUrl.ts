// URL identity for "the thing I was looking at".
//
// This file exists three times and must stay byte-identical:
//   apps/client-chrome/src/normalizeUrl.ts
//   apps/server-context/src/normalizeUrl.ts
//   apps/server-mcp/src/normalizeUrl.ts
// `pnpm test:repo` fails when the copies differ. The server stores the result
// in `context.browser.normalizedUrl`, so changing a rule means older records
// keep the value computed by the old rule until they are backfilled.

const TRACKING_PARAMS = new Set([
  "fbclid", "gclid", "dclid", "gbraid", "wbraid", "msclkid", "yclid", "twclid", "ttclid",
  "igshid", "mc_cid", "mc_eid", "_hsenc", "_hsmi", "_ga", "_gl", "srsltid", "ref_src", "ref_url",
]);

const YOUTUBE_HOSTS = new Set(["youtube.com", "m.youtube.com", "youtube-nocookie.com"]);
const YOUTUBE_VIDEO_PATH = /^\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{6,})\/?$/;
const YOUTUBE_ID = /^[A-Za-z0-9_-]{6,}$/;

function isTrackingParam(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith("utm_") || TRACKING_PARAMS.has(lower);
}

function youtubeVideoId(host: string, url: URL): string | undefined {
  if (host === "youtu.be") {
    const id = url.pathname.split("/")[1] ?? "";
    return YOUTUBE_ID.test(id) ? id : undefined;
  }
  if (!YOUTUBE_HOSTS.has(host)) return undefined;
  if (url.pathname === "/watch" || url.pathname === "/watch/") {
    const id = url.searchParams.get("v") ?? "";
    return YOUTUBE_ID.test(id) ? id : undefined;
  }
  return YOUTUBE_VIDEO_PATH.exec(url.pathname)?.[1];
}

/**
 * Returns one stable string for every address of the same page:
 * - a YouTube video in any form (watch, youtu.be, shorts, embed, live) becomes
 *   `https://www.youtube.com/watch?v=<id>`; `t`, `si`, `list`, `feature` … are dropped
 * - tracking parameters (`utm_*`, `fbclid`, `gclid`, …) are dropped
 * - the fragment is dropped, except hash routes (`#/…`, `#!…`)
 * - a leading `www.`, a trailing slash, and credentials are dropped
 * - remaining query parameters are sorted by name
 * Anything that is not an http(s) URL is returned trimmed and otherwise unchanged.
 */
export function normalizeUrl(input: string): string {
  const trimmed = input.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return trimmed;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return trimmed;

  const host = url.hostname.replace(/^www\./, "");
  const videoId = youtubeVideoId(host, url);
  if (videoId) return `https://www.youtube.com/watch?v=${videoId}`;

  const params = [...url.searchParams.entries()]
    .filter(([name]) => !isTrackingParam(name))
    .map(([name, value], index) => ({ name, value, index }))
    .sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : left.index - right.index);
  const query = new URLSearchParams(params.map(({ name, value }) => [name, value])).toString();
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") || "/" : "/";
  const port = url.port ? `:${url.port}` : "";
  const hash = url.hash.startsWith("#/") || url.hash.startsWith("#!") ? url.hash : "";
  return `${url.protocol}//${host}${port}${path}${query ? `?${query}` : ""}${hash}`;
}
