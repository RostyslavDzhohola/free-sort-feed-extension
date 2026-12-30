// Opt-in Instagram overlay: a small badge on each video in the feed, the Reels tab and reel
// pages with its views, the creator's followers, views ÷ followers, and OUTLIER at 5× or more.
// Views come from the page's own data (feed-bridge.ts). Followers come from the page when it has
// them. Missing counts use bounded media and profile lookups while the video is visible.
import { requestFeedMedia, type FeedMedia } from "./shared/feed-protocol";
import {
  feedVerdict,
  feedViewsLabel,
  isFresh,
  mediaCode,
  mergeFollowerCache,
  pruneFollowerCache,
  type FollowerCacheEntry,
} from "./shared/feed-stats";
import { LOOKUP_GAP_MS, LOOKUP_BACKOFF_MS, mediaViews, profileMetadata, retryDelay, type ProfileCount } from "./shared/feed-lookups";
import { FEED_BACKOFF_KEY, FEED_OVERLAY_KEY, FOLLOWER_CACHE_KEY } from "./shared/storage-keys";
import { formatCount, formatMultiple } from "./shared/videos";

declare global {
  interface Window {
    __outliers_feed_overlay: boolean | undefined;
  }
}

const SWEEP_MS = 700;
const LOOKUP_TIMEOUT_MS = 12_000;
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

  let enabled = false;
  let generation = 0;
  let sweepTimer: number | null = null;
  let host: HTMLElement | null = null;
  let layer: HTMLElement | null = null;
  const badges = new Map<HTMLVideoElement, HTMLElement>();
  const media = new Map<string, FeedMedia>();
  // Keep video IDs and their results only in this tab. A null result also prevents repeated misses.
  const checkedViews = new Map<string, number | null>();
  let followerCache: Record<string, FollowerCacheEntry> = {};
  let lookup: AbortController | null = null;
  let nextLookupAt = 0;
  let backoffUntil = 0;
  let saveTimer: number | null = null;
  let frame: number | null = null;
  // The video each badge belongs to, and that video's post.
  const placed: Array<{ video: HTMLVideoElement; code: string; inArticle: boolean }> = [];

  function ensureLayer(): { host: HTMLElement; layer: HTMLElement } {
    if (layer && host?.isConnected) return { host, layer };
    host = document.createElement("outliers-feed-overlay");
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = CSS;
    layer = document.createElement("div");
    layer.className = "layer";
    root.append(style, layer);
    document.documentElement.appendChild(host);
    badges.clear();
    return { host, layer };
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

  function followersFor(m: FeedMedia): ProfileCount | undefined {
    if (m.followers != null) return { followers: m.followers };
    if (!m.username || !/^[a-z0-9._]{1,30}$/i.test(m.username)) return { followers: null };
    const entry = followerCache[m.username.toLowerCase()];
    return isFresh(entry, Date.now()) ? entry : undefined;
  }

  // Every Instagram tab keeps its own copy; saves merge with what other tabs stored, newer wins.
  function adoptCache(incoming: Record<string, FollowerCacheEntry>): Record<string, FollowerCacheEntry> {
    followerCache = pruneFollowerCache(mergeFollowerCache(followerCache, incoming), Date.now());
    return followerCache;
  }

  function remember(key: string, count: ProfileCount | null): void {
    followerCache[key] = { followers: null, ...count, at: Date.now() };
    if (saveTimer != null) return;
    const session = generation;
    saveTimer = window.setTimeout(function () {
      saveTimer = null;
      chrome.storage.local.get(FOLLOWER_CACHE_KEY).then(function (stored) {
        if (!enabled || session !== generation) return;
        const theirs = stored[FOLLOWER_CACHE_KEY] as Record<string, FollowerCacheEntry> | undefined;
        return chrome.storage.local.set({ [FOLLOWER_CACHE_KEY]: adoptCache(theirs && typeof theirs === "object" ? theirs : {}) });
      }).catch(function () {
        // Non-fatal: the count is looked up again next time.
      });
    }, 2000);
  }

  function pauseLookups(delay: number): void {
    backoffUntil = Math.max(backoffUntil, Date.now() + delay);
    void chrome.storage.local.set({ [FEED_BACKOFF_KEY]: backoffUntil }).catch(() => {});
  }

  // One in-flight request and one cooldown for both routes. No queue of scrolled-past posts.
  async function lookupMissing(code: string, m: FeedMedia): Promise<void> {
    if (!enabled || document.hidden || lookup || Date.now() < Math.max(nextLookupAt, backoffUntil)) return;
    const pk = m.pk && /^\d+$/.test(m.pk) ? m.pk : null;
    const needsViews = m.views == null && !m.viewsHidden && pk && !checkedViews.has(code);
    const handle = m.username?.toLowerCase();
    if (!needsViews && (!handle || followersFor(m) !== undefined || handle === "." || handle === "..")) return;
    const controller = new AbortController();
    lookup = controller;
    const { signal } = controller;
    const timeout = window.setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
    try {
      const path = needsViews ? "/api/v1/media/" + pk + "/info/" : "/" + handle + "/";
      const res = await fetch(path, {
        credentials: "include",
        redirect: "manual",
        cache: "no-store",
        headers: needsViews ? { "x-ig-app-id": IG_APP_ID, "x-requested-with": "XMLHttpRequest" } : {},
        signal,
      });
      if (signal.aborted) return;
      if (!res.ok && res.status !== 404) {
        pauseLookups(retryDelay(res.headers.get("Retry-After"), Date.now()));
        return;
      }
      if (needsViews && pk) {
        const views = res.ok ? mediaViews(await res.json(), code, pk) : null;
        if (signal.aborted) return;
        if (checkedViews.size >= 500) checkedViews.delete(checkedViews.keys().next().value!);
        checkedViews.set(code, views);
      } else if (handle) {
        const result = await profileMetadata(res, handle);
        if (signal.aborted) return;
        remember(handle, result);
      }
    } catch {
      if (!signal.aborted) pauseLookups(LOOKUP_BACKOFF_MS);
    } finally {
      window.clearTimeout(timeout);
      if (lookup === controller) {
        if (signal.aborted) pauseLookups(LOOKUP_BACKOFF_MS);
        lookup = null;
        nextLookupAt = Date.now() + LOOKUP_GAP_MS;
        schedulePaint();
      }
    }
  }

  // ── Drawing ─────────────────────────────────────────────────────────────
  function span(cls: string, text: string): HTMLSpanElement {
    const s = document.createElement("span");
    if (cls) s.className = cls;
    s.textContent = text;
    return s;
  }

  function fillBadge(badge: HTMLElement, code: string, m: FeedMedia): void {
    const profile = followersFor(m);
    const views = m.views ?? (m.viewsHidden ? null : checkedViews.get(code) ?? null);
    const followers = profile?.followers;
    const verdict = feedVerdict(views, followers ?? null, profile?.roundingUnit);
    const approx = profile?.roundingUnit ? "≈" : "";
    const waiting = Date.now() >= backoffUntil;
    const pendingViews = views == null && !m.viewsHidden && m.pk && !checkedViews.has(code) && waiting;
    const parts: HTMLElement[] = [span("", pendingViews ? "… views" : feedViewsLabel(views, m.viewsHidden))];
    parts.push(span("sep", "·"));
    if (!profile && waiting) parts.push(span("dim", "… followers"));
    else if (followers == null) parts.push(span("dim", "Followers unavailable"));
    else parts.push(span("dim", approx + formatCount(followers) + " followers"));
    if (verdict.multiple != null) {
      parts.push(span("sep", "·"));
      parts.push(span("", approx + formatMultiple(verdict.multiple)));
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
    const root = ensureLayer().layer;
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
      fillBadge(badge, p.code, m);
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
      const codes = Array.from(new Set(want));
      const fresh = requestFeedMedia(ensureLayer().host, codes);
      for (const code of codes) {
        const m = fresh[code];
        if (!m) continue;
        media.set(code, m);
        if (m.isVideo || m.views != null) void lookupMissing(code, m);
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
    if (enabled === next && generation !== 0) return;
    const session = ++generation;
    enabled = next;
    if (!enabled) {
      lookup?.abort();
      lookup = null;
      if (sweepTimer != null) window.clearInterval(sweepTimer);
      if (saveTimer != null) window.clearTimeout(saveTimer);
      if (frame != null) cancelAnimationFrame(frame);
      sweepTimer = saveTimer = frame = null;
      window.removeEventListener("scroll", schedulePaint, true);
      window.removeEventListener("resize", schedulePaint);
      media.clear();
      checkedViews.clear();
      followerCache = {};
      clearAll();
      return;
    }

    chrome.storage.local.get([FOLLOWER_CACHE_KEY, FEED_BACKOFF_KEY]).then(function (stored) {
      if (typeof stored[FEED_BACKOFF_KEY] === "number") backoffUntil = Math.max(backoffUntil, stored[FEED_BACKOFF_KEY]);
      const cached = stored[FOLLOWER_CACHE_KEY] as Record<string, FollowerCacheEntry> | undefined;
      if (session === generation && cached && typeof cached === "object") adoptCache(cached);
    }).catch(function () {
      // A missing cache does not change the user's explicit preference.
    }).then(function () {
      if (session !== generation || !enabled) return;
      window.addEventListener("scroll", schedulePaint, { passive: true, capture: true });
      window.addEventListener("resize", schedulePaint, { passive: true });
      sweepTimer = window.setInterval(sweep, SWEEP_MS);
      sweep();
    });
  }

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== "local") return;
    if (FEED_OVERLAY_KEY in changes) applyEnabled(changes[FEED_OVERLAY_KEY]!.newValue === true);
    const until = changes[FEED_BACKOFF_KEY]?.newValue;
    if (typeof until === "number") backoffUntil = Math.max(backoffUntil, until);
    const saved = changes[FOLLOWER_CACHE_KEY]?.newValue as Record<string, FollowerCacheEntry> | undefined;
    if (enabled && saved && typeof saved === "object") {
      adoptCache(saved);
      schedulePaint();
    }
  });
  chrome.storage.local.get(FEED_OVERLAY_KEY).then(function (stored) {
    // A change event can arrive before this initial read returns.
    if (generation === 0) applyEnabled(stored[FEED_OVERLAY_KEY] === true);
  }).catch(function () {
    // Without the preference we have no consent to read the page.
  });
}

init();
