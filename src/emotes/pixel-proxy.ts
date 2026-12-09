/** Shared client-side policy for consumers that need readable image pixels.
 * The deployed Sketchy Chat service independently validates all requests.
 * Normal image display should continue using the original provider URL.
 */
export const PUBLIC_EMOTE_PROXY_ENDPOINT = 'https://sketchy-chat.vercel.app/api/emote';

const approved: Record<string, RegExp> = {
  'static-cdn.jtvnw.net': /^\/(?:emoticons|badges)\/[-\w./]+$/,
  'cdn.betterttv.net': /^\/emote\/[-\w./]+$/,
  'cdn.frankerfacez.com': /^\/(?:emote|badge)\/[-\w./]+$/,
  'cdn.7tv.app': /^\/emote\/[-\w./]+$/,
  'cdn.7tv.gg': /^\/emote\/[-\w./]+$/,
  'd2egosedh0nm8l.cloudfront.net': /^\/emotes\/[0-9]+\/fullsize$/,
};

export function parseApprovedEmoteSource(input: string): URL | null {
  if (input.length < 18 || input.length > 700 ||
      /[\\\s#@]/.test(input) || /%2e|%2f|%5c|%00/i.test(input) ||
      /(?:^|\/)\.{1,2}(?:\/|\?|$)/.test(input.split('?')[0])) return null;
  let url: URL;
  try { url = new URL(input); } catch { return null; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      url.hash || !Object.hasOwn(approved, url.hostname) || !approved[url.hostname].test(url.pathname)) return null;
  if (url.search.length > 160 || /[\r\n]/.test(url.search)) return null;
  return url;
}

/** Explicitly opt into the existing Pages-origin service or a compatible local route. */
export function getEmotePixelProxyUrl(input: string, mode: 'public-pages' | 'same-origin' = 'public-pages'): string | null {
  const url = parseApprovedEmoteSource(input);
  const endpoint = mode === 'same-origin' ? '/api/emote' : PUBLIC_EMOTE_PROXY_ENDPOINT;
  return url ? endpoint + '?url=' + encodeURIComponent(url.href) : null;
}
