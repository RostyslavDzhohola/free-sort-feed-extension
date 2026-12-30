// Runs in the page's MAIN world only after the user enables the feed overlay. It answers with
// the counts Instagram's Relay store already holds for the posts on screen, including views the
// home feed doesn't display. It never makes a request of its own.
import { STOP_FEED_BRIDGE, FEED_REQUEST_EVENT, FEED_RESPONSE_EVENT, type FeedMediaMap } from "./shared/feed-protocol";
import { viewCount } from "./shared/feed-lookups";
import { findRelayStore, linkedRecord, toCount, type RelaySource, type RelayStore } from "./shared/relay";

declare global {
  interface Window {
    __outliers_feed_bridge: boolean | undefined;
  }
}

let relayStore: RelayStore | null = null;
// Cache only the record IDs we needed. Always read the live record, even on a hit.
const index = new Map<string, string>();
const misses = new Map<string, number>();

function findRecords(source: RelaySource, codes: string[]) {
  const records = new Map<string, Record<string, unknown>>();
  const missing = new Set<string>();
  const now = Date.now();
  for (const code of codes) {
    const id = index.get(code);
    const record = id ? source.get(id) : null;
    if (record?.code === code && record.__typename === "XDTMediaDict") records.set(code, record);
    else if ((misses.get(code) ?? 0) <= now) missing.add(code);
  }
  if (!missing.size) return records;

  // Newly loaded posts usually sit at the end. An ad without a record must never
  // put a different post on cooldown, even when Instagram replaces records in place.
  const ids = source.getRecordIDs();
  for (let i = ids.length - 1; i >= 0 && missing.size; i--) {
    const id = ids[i]!;
    const record = source.get(id);
    if (record?.__typename !== "XDTMediaDict" || typeof record.code !== "string" || !missing.delete(record.code)) continue;
    if (index.size >= 500) index.delete(index.keys().next().value!);
    index.set(record.code, id);
    misses.delete(record.code);
    records.set(record.code, record);
  }
  for (const code of missing) {
    if (misses.size >= 50) misses.delete(misses.keys().next().value!);
    misses.set(code, now + 1000);
  }
  return records;
}

function readFeedMedia(codes: string[]): FeedMediaMap {
  if (!relayStore) relayStore = findRelayStore();
  if (!relayStore) return {};
  const source = relayStore.getSource();
  const out: FeedMediaMap = {};
  for (const [code, record] of findRecords(source, codes)) {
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
      index.clear();
      misses.clear();
      console.warn("[outliers] feed bridge could not read the page:", err);
    }
    document.dispatchEvent(new CustomEvent(FEED_RESPONSE_EVENT, { detail: JSON.stringify(result) }));
  }, { signal: controller.signal });
}
