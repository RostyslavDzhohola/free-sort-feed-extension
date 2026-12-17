// Always-on Instagram overlay: a small badge on each video in the feed, the Reels tab and reel
// pages with its views, the creator's followers, views ÷ followers, and OUTLIER at 5× or more.
// Views come from the page's own data (feed-bridge.ts). Followers come from the page when it has
// them, otherwise from one profile lookup per creator, kept for a day.
import { requestFeedMedia, type FeedMedia } from "./shared/feed-protocol";
import {
  feedVerdict,
  followersFromProfileInfo,
  isFresh,
  mediaCode,
  mergeFollowerCache,
  pruneFollowerCache,
  type FollowerCacheEntry,
} from "./shared/feed-stats";
import { FEED_OVERLAY_KEY, FOLLOWER_CACHE_KEY } from "./shared/storage-keys";
import { formatCount, formatMultiple } from "./shared/videos";

declare global {
  interface Window {
    __outliers_feed_overlay: boolean | undefined;
  }
}

const SWEEP_MS = 700;
const LOOKUP_GAP_MS = 1500;
const LOOKUP_BACKOFF_MS = 10 * 60 * 1000;
const MIN_VIDEO_WIDTH = 160;
// Instagram's own web app id, sent by instagram.com with every API call.
const IG_APP_ID = "936619743392459";

const CSS = `
:host { all: initial; }
.layer { position: fixed; inset: 0; pointer-events: none; z-index: 2147483000; }
.badge {
  position: fixed; display: flex; align-items: center; gap: 6px; max-width: 320px;
  padding: 5px 9px; border-radius: 999px; white-space: nowrap;
  font: 600 12px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  color: #fff; background: rgba(12, 12, 14, 0.78); box-shadow: 0 1px 6px rgba(0,0,0,0.35);
  backdrop-filter: blur(6px);
}
.badge .dim { color: rgba(255,255,255,0.62); font-weight: 500; }
.badge .sep { color: rgba(255,255,255,0.35); }
.badge .tag { padding: 2px 6px; border-radius: 999px; font-size: 10.5px; letter-spacing: 0.04em; background: #12b76a; color: #fff; }
.badge.outlier { box-shadow: 0 0 0 1.5px #12b76a, 0 1px 6px rgba(0,0,0,0.35); }
`;

function init(): void {
  if (window.__outliers_feed_overlay) return;
  window.__outliers_feed_overlay = true;

  let enabled = true;
  let host: HTMLElement | null = null;
  let layer: HTMLElement | null = null;
  const badges = new Map<HTMLVideoElement, HTMLElement>();
  const media = new Map<string, FeedMedia>();
  let followerCache: Record<string, FollowerCacheEntry> = {};
  const queue: string[] = [];
  let lookupBusy = false;
  let backoffUntil = 0;
  let saveTimer: number | null = null;
  let retryTimer: number | null = null;
  let frame: number | null = null;
  // The video each badge belongs to, and that video's post.
  const placed: Array<{ video: HTMLVideoElement; code: string; inArticle: boolean }> = [];

  function ensureLayer(): HTMLElement {
    if (layer && host?.isConnected) return layer;
    host = document.createElement("outliers-feed-overlay");
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = CSS;
    layer = document.createElement("div");
    layer.className = "layer";
    root.append(style, layer);
    document.documentElement.appendChild(host);
    badges.clear();
    return layer;
  }

  function clearAll(): void {
    badges.forEach(function (b) {
      b.remove();
    });
    badges.clear();
    placed.length = 0;
    host?.remove();
    host = null;
    layer = null;
  }

  // ── Which post a video belongs to ───────────────────────────────────────
  function codeInside(el: Element): string | null {
    const links = el.querySelectorAll("a[href]");
    let found: string | null = null;
    for (let i = 0; i < links.length; i++) {
      const code = mediaCode(links[i]!.getAttribute("href") ?? "");
      if (!code) continue;
      if (found && found !== code) return null;
      found = code;
    }
    return found;
  }

  function codeForVideo(video: HTMLVideoElement, urlCode: string | null, largest: HTMLVideoElement | null): { code: string; inArticle: boolean } | null {
    const article = video.closest("article");
    if (article) {
      const code = codeInside(article);
      return code ? { code, inArticle: true } : null;
    }
    // Reels tab and reel pages: the address names the reel playing, the biggest one on screen.
    if (urlCode && video === largest) return { code: urlCode, inArticle: false };
    return null;
  }

  function visibleArea(rect: DOMRect): number {
    const w = Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0);
    const h = Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0);
    return w > 0 && h > 0 ? w * h : 0;
  }

  // ── Follower lookups ────────────────────────────────────────────────────
  function followersFor(username: string | null, fromPage: number | null): number | null | undefined {
    if (fromPage != null) return fromPage;
    if (!username) return undefined;
    const entry = followerCache[username.toLowerCase()];
    return isFresh(entry, Date.now()) ? entry.followers : undefined;
  }

  function queueLookup(username: string): void {
    const key = username.toLowerCase();
    if (isFresh(followerCache[key], Date.now()) || queue.includes(key)) return;
    queue.push(key);
    void runQueue();
  }

  // Every Instagram tab keeps its own copy; saves merge with what other tabs stored, newer wins.
  function adoptCache(incoming: Record<string, FollowerCacheEntry>): Record<string, FollowerCacheEntry> {
    followerCache = pruneFollowerCache(mergeFollowerCache(followerCache, incoming), Date.now());
    return followerCache;
  }

  function remember(key: string, followers: number | null): void {
    followerCache[key] = { followers, at: Date.now() };
    if (saveTimer != null) return;
    saveTimer = window.setTimeout(function () {
      saveTimer = null;
      chrome.storage.local.get(FOLLOWER_CACHE_KEY).then(function (stored) {
        const theirs = stored[FOLLOWER_CACHE_KEY] as Record<string, FollowerCacheEntry> | undefined;
        return chrome.storage.local.set({ [FOLLOWER_CACHE_KEY]: adoptCache(theirs && typeof theirs === "object" ? theirs : {}) });
      }).catch(function () {
        // Non-fatal: the count is looked up again next time.
      });
    }, 2000);
  }

  // After a backoff, carry on with whoever is still waiting.
  function retryAfterBackoff(): void {
    if (retryTimer != null) return;
    retryTimer = window.setTimeout(function () {
      retryTimer = null;
      void runQueue();
    }, Math.max(0, backoffUntil - Date.now()) + 250);
  }

  async function runQueue(): Promise<void> {
    if (lookupBusy) return;
    lookupBusy = true;
    try {
      while (queue.length > 0 && enabled) {
        if (Date.now() < backoffUntil) {
          retryAfterBackoff();
          break;
        }
        // Look up the creators still on screen first; anyone scrolled past waits.
        const onScreen = new Set(placedUsernames());
        const at = queue.findIndex((u) => onScreen.has(u));
        const key = queue.splice(at >= 0 ? at : 0, 1)[0]!;
        if (isFresh(followerCache[key], Date.now())) continue;
        try {
          const res = await fetch("/api/v1/users/web_profile_info/?username=" + encodeURIComponent(key), {
            credentials: "include",
            headers: { "x-ig-app-id": IG_APP_ID, "x-requested-with": "XMLHttpRequest" },
          });
          if (res.status === 404) {
            remember(key, null);
          } else if (!res.ok) {
            // Rate limited or signed out: stop asking for a while.
            backoffUntil = Date.now() + LOOKUP_BACKOFF_MS;
            queue.unshift(key);
            retryAfterBackoff();
            break;
          } else {
            remember(key, followersFromProfileInfo(await res.json()));
          }
        } catch {
          backoffUntil = Date.now() + LOOKUP_BACKOFF_MS;
          queue.unshift(key);
          retryAfterBackoff();
          break;
        }
        schedulePaint();
        await new Promise((r) => setTimeout(r, LOOKUP_GAP_MS));
      }
    } finally {
      lookupBusy = false;
    }
  }

  function placedUsernames(): string[] {
    const out: string[] = [];
    for (const p of placed) {
      const u = media.get(p.code)?.username;
      if (u) out.push(u.toLowerCase());
    }
    return out;
  }

  // ── Drawing ─────────────────────────────────────────────────────────────
  function span(cls: string, text: string): HTMLSpanElement {
    const s = document.createElement("span");
    if (cls) s.className = cls;
    s.textContent = text;
    return s;
  }

  function fillBadge(badge: HTMLElement, m: FeedMedia): void {
    const followers = followersFor(m.username, m.followers);
    const verdict = feedVerdict(m.views, followers ?? null);
    const parts: HTMLElement[] = [];
    parts.push(span("", m.views != null ? formatCount(m.views) + " views" : "views hidden"));
    parts.push(span("sep", "·"));
    if (followers === undefined) parts.push(span("dim", "… followers"));
    else if (followers === null) parts.push(span("dim", "followers —"));
    else parts.push(span("dim", formatCount(followers) + " followers"));
    if (verdict.multiple != null) {
      parts.push(span("sep", "·"));
      parts.push(span("", formatMultiple(verdict.multiple)));
    }
    if (verdict.isOutlier) parts.push(span("tag", "OUTLIER"));
    badge.replaceChildren(...parts);
    badge.classList.toggle("outlier", verdict.isOutlier);
  }

  function position(badge: HTMLElement, video: HTMLVideoElement, inArticle: boolean): void {
    const rect = video.getBoundingClientRect();
    // Feed posts lay the creator's name over the top of the video; sit just under it.
    const top = rect.top + (inArticle ? 58 : 14);
    const left = rect.left + 10;
    const visible = rect.width >= MIN_VIDEO_WIDTH && top > 0 && top + 24 < Math.min(rect.bottom, window.innerHeight);
    badge.style.display = visible ? "flex" : "none";
    badge.style.transform = "translate(" + Math.round(left) + "px," + Math.round(top) + "px)";
    badge.style.left = "0";
    badge.style.top = "0";
    badge.style.maxWidth = Math.max(120, rect.width - 20) + "px";
  }

  function paint(): void {
    frame = null;
    if (!enabled) return;
    const root = ensureLayer();
    const keep = new Set<HTMLVideoElement>();
    for (const p of placed) {
      const m = media.get(p.code);
      if (!m || !p.video.isConnected) continue;
      let badge = badges.get(p.video);
      if (!badge) {
        badge = document.createElement("div");
        badge.className = "badge";
        root.appendChild(badge);
        badges.set(p.video, badge);
      }
      fillBadge(badge, m);
      position(badge, p.video, p.inArticle);
      keep.add(p.video);
    }
    badges.forEach(function (badge, video) {
      if (!keep.has(video)) {
        badge.remove();
        badges.delete(video);
      }
    });
  }

  function schedulePaint(): void {
    if (frame == null) frame = requestAnimationFrame(paint);
  }

  // ── Finding videos ──────────────────────────────────────────────────────
  function sweep(): void {
    if (!enabled) return;
    const urlCode = mediaCode(window.location.pathname);
    const videos = Array.from(document.querySelectorAll("video"));
    const rects = videos.map((v) => v.getBoundingClientRect());
    let largest: HTMLVideoElement | null = null;
    let largestArea = 0;
    videos.forEach(function (v, i) {
      const area = visibleArea(rects[i]!);
      if (area > largestArea) {
        largestArea = area;
        largest = v;
      }
    });
    placed.length = 0;
    const want: string[] = [];
    videos.forEach(function (video, i) {
      const rect = rects[i]!;
      if (rect.width < MIN_VIDEO_WIDTH || visibleArea(rect) === 0) return;
      const hit = codeForVideo(video, urlCode, largest);
      if (!hit) return;
      placed.push({ video, code: hit.code, inArticle: hit.inArticle });
      want.push(hit.code);
    });
    if (want.length > 0) {
      const fresh = requestFeedMedia(Array.from(new Set(want)));
      for (const code of Object.keys(fresh)) {
        const m = fresh[code]!;
        media.set(code, m);
        if (m.followers == null && m.username) queueLookup(m.username);
      }
    }
    // Photos have no views to compare; leave them alone.
    for (let i = placed.length - 1; i >= 0; i--) {
      const m = media.get(placed[i]!.code);
      if (!m || (!m.isVideo && m.views == null)) placed.splice(i, 1);
    }
    if (media.size > 500) media.clear();
    schedulePaint();
  }

  // ── Wiring ──────────────────────────────────────────────────────────────
  function applyEnabled(next: boolean): void {
    enabled = next;
    if (enabled) {
      sweep();
      void runQueue();
    } else {
      clearAll();
    }
  }

  chrome.storage.local.get([FEED_OVERLAY_KEY, FOLLOWER_CACHE_KEY]).then(function (stored) {
    const cached = stored[FOLLOWER_CACHE_KEY] as Record<string, FollowerCacheEntry> | undefined;
    if (cached && typeof cached === "object") adoptCache(cached);
    applyEnabled(stored[FEED_OVERLAY_KEY] !== false);
  }).catch(function () {
    applyEnabled(true);
  });

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== "local") return;
    if (FEED_OVERLAY_KEY in changes) applyEnabled(changes[FEED_OVERLAY_KEY]!.newValue !== false);
    const saved = changes[FOLLOWER_CACHE_KEY]?.newValue as Record<string, FollowerCacheEntry> | undefined;
    if (saved && typeof saved === "object") {
      adoptCache(saved);
      schedulePaint();
    }
  });

  window.addEventListener("scroll", schedulePaint, { passive: true, capture: true });
  window.addEventListener("resize", schedulePaint, { passive: true });
  window.setInterval(sweep, SWEEP_MS);
}

init();
