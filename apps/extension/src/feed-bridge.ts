// Runs in the page's MAIN world only after the user enables the feed overlay. It answers with
// the counts Instagram's Relay store already holds for the posts on screen, including views the
// home feed doesn't display. It never makes a request of its own.
import { STOP_FEED_BRIDGE, FEED_REQUEST_EVENT, FEED_RESPONSE_EVENT, type FeedMediaMap } from "./shared/feed-protocol";
import { viewCount } from "./shared/feed-lookups";
import { findRelayStore, linkedRecord, toCount, type RelayStore } from "./shared/relay";

declare global {
  interface Window {
    __outliers_feed_bridge: boolean | undefined;
  }
}

let relayStore: RelayStore | null = null;
// Shortcode → record id, rebuilt when the store gains or loses records.
let index = new Map<string, string>();
let indexedCount = -1;
let lastForcedRebuild = 0;
const FORCED_REBUILD_GAP_MS = 5000;

function refreshIndex(store: RelayStore): void {
  const source = store.getSource();
  const ids = source.getRecordIDs();
  if (ids.length === indexedCount) return;
  const next = new Map<string, string>();
  for (let i = 0; i < ids.length; i++) {
    const record = source.get(ids[i]!);
    if (record && record.__typename === "XDTMediaDict" && typeof record.code === "string") next.set(record.code, ids[i]!);
  }
  index = next;
  indexedCount = ids.length;
}

function readFeedMedia(codes: string[]): FeedMediaMap {
  if (!relayStore) relayStore = findRelayStore();
  if (!relayStore) return {};
  refreshIndex(relayStore);
  const source = relayStore.getSource();
  const out: FeedMediaMap = {};
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i]!;
    let id = index.get(code);
    if (!id && Date.now() - lastForcedRebuild > FORCED_REBUILD_GAP_MS) {
      // Loaded since the last count check, with as many records leaving as arriving. Posts
      // the store never had (ads, say) stay missing, so this runs at most every few seconds.
      lastForcedRebuild = Date.now();
      indexedCount = -1;
      refreshIndex(relayStore);
      id = index.get(code);
    }
    const record = id ? source.get(id) : null;
    if (!record || record.code !== code) continue;
    const user = linkedRecord(source, record.user) ?? linkedRecord(source, record.owner);
    const followedBy = user ? linkedRecord(source, user.edge_followed_by) : null;
    out[code] = {
      pk: record.pk != null && /^\d+$/.test(String(record.pk)) ? String(record.pk) : null,
      views: viewCount(record),
      username: user && typeof user.username === "string" ? user.username : null,
      followers: user ? (toCount(user.follower_count) ?? (followedBy ? toCount(followedBy.count) : null)) : null,
      isVideo: record.media_type === 2 || record.product_type === "clips" || record.video_duration != null,
      viewsHidden: record.like_and_view_counts_disabled === true,
    };
  }
  return out;
}

if (!window.__outliers_feed_bridge) {
  window.__outliers_feed_bridge = true;
  const controller = new AbortController();
  document.addEventListener(STOP_FEED_BRIDGE, function () {
    controller.abort();
    window.__outliers_feed_bridge = false;
  }, { once: true });
  document.addEventListener(FEED_REQUEST_EVENT, function (ev) {
    // Only the active overlay sends requests. Its host is removed when disabled.
    if (!(ev.target instanceof HTMLElement) || ev.target.localName !== "outliers-feed-overlay") return;
    let codes: string[] = [];
    try {
      const parsed = JSON.parse(String((ev as CustomEvent<unknown>).detail)) as unknown;
      if (Array.isArray(parsed)) codes = parsed.filter((c): c is string => typeof c === "string").slice(0, 50);
    } catch {
      return;
    }
    let result: FeedMediaMap = {};
    try {
      result = readFeedMedia(codes);
    } catch (err) {
      // A store that moved under us is found again on the next request.
      relayStore = null;
      indexedCount = -1;
      console.warn("[outliers] feed bridge could not read the page:", err);
    }
    document.dispatchEvent(new CustomEvent(FEED_RESPONSE_EVENT, { detail: JSON.stringify(result) }));
  }, { signal: controller.signal });
}
