// Protocol between the feed overlay (isolated world, feed-overlay.ts) and its MAIN-world
// bridge (feed-bridge.ts), on synchronous DOM events like the scanner's bridge. Details
// cross the world boundary as JSON strings.

export const START_FEED_BRIDGE = "outliers:start-feed-bridge";
export const STOP_FEED_BRIDGE = "outliers:stop-feed-bridge";
export const FEED_REQUEST_EVENT = "outliers:feed-request";
export const FEED_RESPONSE_EVENT = "outliers:feed-response";

/** What the page holds for one post. */
export interface FeedMedia {
  pk: string | null;
  views: number | null;
  username: string | null;
  /** Present only when the page already loaded the creator's profile (a hover card, say). */
  followers: number | null;
  isVideo: boolean;
  viewsHidden: boolean;
}

export type FeedMediaMap = Record<string, FeedMedia>;

/** Ask the bridge about these shortcodes. Returns {} when the bridge isn't there. */
export function requestFeedMedia(host: HTMLElement, codes: string[]): FeedMediaMap {
  let result: FeedMediaMap = {};
  const onResponse = function (ev: Event): void {
    const detail = (ev as CustomEvent<unknown>).detail;
    if (typeof detail !== "string") return;
    try {
      const parsed = JSON.parse(detail) as unknown;
      if (parsed && typeof parsed === "object") result = parsed as FeedMediaMap;
    } catch {
      // Ignore malformed responses
    }
  };
  document.addEventListener(FEED_RESPONSE_EVENT, onResponse);
  try {
    host.dispatchEvent(new CustomEvent(FEED_REQUEST_EVENT, { bubbles: true, detail: JSON.stringify(codes) }));
  } finally {
    document.removeEventListener(FEED_RESPONSE_EVENT, onResponse);
  }
  return result;
}
