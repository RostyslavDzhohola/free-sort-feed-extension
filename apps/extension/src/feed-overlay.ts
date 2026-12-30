// Opt-in Instagram overlay: stats alongside each video in the feed, the Reels tab and reel
// pages with its views, the creator's followers, views ÷ followers, and OUTLIER at 5× or more.
// Views come from the page's own data (feed-bridge.ts). Followers come from the page when it has
// them. Missing counts use bounded media and profile lookups while the video is visible.
import { START_FEED_BRIDGE, STOP_FEED_BRIDGE, requestFeedMedia, type FeedMedia } from "./shared/feed-protocol";
import { FollowerCache, feedVerdict, feedViewsLabel, mediaCode } from "./shared/feed-stats";
import { LOOKUP_GAP_MS, LOOKUP_BACKOFF_MS, MAX_BACKOFF_MS, mediaDetails, profileMetadata, retryDelay, type ProfileCount } from "./shared/feed-lookups";
import { FEED_BACKOFF_KEY, FEED_OVERLAY_KEY } from "./shared/storage-keys";
import { MAX_CARD_HEIGHT, statsPlacement, videoIdentity, visibleVideo } from "./shared/feed-video";
import { formatCount, formatMultiple, OUTLIER_MULTIPLIER } from "./shared/videos";

declare global {
  interface Window {
    __outliers_feed_overlay: boolean | undefined;
  }
}

const SWEEP_MS = 700;
const LOOKUP_TIMEOUT_MS = 12_000;
// Instagram's own web app id, sent by instagram.com with every API call.
const IG_APP_ID = "936619743392459";

const CSS = `
:host { all: initial; }
.layer { position: fixed; inset: 0; pointer-events: none; overflow: hidden; z-index: 2147483000; }
.badge {
  position: absolute; left: 0; top: 0; display: flex; flex-direction: column; gap: 6px;
  box-sizing: border-box; width: max-content; padding: 12px 14px; border-radius: 12px;
  font: 500 13px/18px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-variant-numeric: tabular-nums; color: #101010; background: #fff;
  border: 1px solid #dedede; white-space: nowrap; overflow: hidden;
}
.row { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
.narrow { padding: 10px; }
.narrow .row { gap: 2px 4px; }
.narrow .result { flex-direction: column; align-items: flex-start; gap: 4px; }
.label { color: #474747; }
.value { font-weight: 650; }
.result { border-top: 1px solid #e5e5e5; padding-top: 9px; margin-top: 3px; }
.multiple { font-size: 18px; line-height: 22px; font-weight: 700; letter-spacing: -0.03em; }
.status { font-size: 12px; }
.outlier { padding: 2px 7px; background: #111; color: #fff; font-size: 11px; line-height: 16px; font-weight: 700; border-radius: 6px; letter-spacing: 0.035em; }
.compact {
  flex-direction: row; flex-wrap: wrap; align-items: center; gap: 4px 12px; padding: 5px 9px;
  border-radius: 8px; background: #111; color: #fff; border-color: #555; font-size: 12px;
}
.compact .row { gap: 4px; }
.compact .label { order: 1; text-transform: lowercase; color: #fff; }
.compact .result { border: 0; padding: 0; margin: 0; }
.compact .multiple { font-size: 13px; line-height: 18px; }
.compact .outlier { color: #111; background: #fff; }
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
  const media = new Map<string, FeedMedia | undefined>();
  // Keep video IDs and their results only in this tab. A null result also prevents repeated misses.
  const checkedViews = new Map<string, number | "hidden" | null>();
  const followerCache = new FollowerCache();
  let lookup: AbortController | null = null;
  let nextLookupAt = 0;
  let backoffUntil = 0;
  let frame: number | null = null;
  let retryTimer: number | null = null;
  let railLinks: Element[] | null = null;
  let railLinkCount = 0;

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
    railLinks = null;
    badges.forEach(function (b) {
      b.remove();
    });
    badges.clear();
    host?.remove();
    host = null;
    layer = null;
  }

  function followersFor(m: FeedMedia): ProfileCount | undefined {
    if (m.followers != null) return { followers: m.followers };
    if (!m.username || !/^[a-z0-9._]{1,30}$/i.test(m.username)) return { followers: null };
    return followerCache.get(m.username.toLowerCase(), Date.now());
  }

  function adoptBackoff(until: unknown): void {
    if (typeof until !== "number" || !Number.isFinite(until)) return;
    const cap = Date.now() + MAX_BACKOFF_MS;
    backoffUntil = Math.max(backoffUntil, Math.min(until, cap));
    // Repair legacy deadlines once so reopening a tab cannot renew an oversized wait.
    if (until > cap) void chrome.storage.local.set({ [FEED_BACKOFF_KEY]: cap }).catch(() => {});
  }

  function pauseLookups(delay: number): void {
    backoffUntil = Math.max(backoffUntil, Date.now() + Math.min(delay, MAX_BACKOFF_MS));
    void chrome.storage.local.set({ [FEED_BACKOFF_KEY]: backoffUntil }).catch(() => {});
  }

  // One in-flight request and one cooldown for both routes. No queue of scrolled-past posts.
  async function lookupMissing(code: string, m: FeedMedia): Promise<void> {
    if (!enabled || document.hidden || lookup || Date.now() < backoffUntil) return;
    const pk = m.pk && /^\d+$/.test(m.pk) ? m.pk : null;
    const needsViews = m.views == null && !m.viewsHidden && pk && !checkedViews.has(code);
    const handle = m.username?.toLowerCase();
    if (!needsViews && (!handle || followersFor(m) !== undefined || handle === "." || handle === "..")) return;
    const remaining = nextLookupAt - Date.now();
    if (remaining > 0) {
      // Recheck what is on screen as soon as the cooldown ends, never queue an old request.
      if (retryTimer == null) retryTimer = window.setTimeout(function () {
        retryTimer = null;
        sweep();
      }, remaining);
      return;
    }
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
        const details = res.ok ? mediaDetails(await res.json(), code, pk, handle) : null;
        if (signal.aborted) return;
        if (checkedViews.size >= 500) checkedViews.delete(checkedViews.keys().next().value!);
        checkedViews.set(code, details?.views ?? null);
        if (handle && details?.followers != null) {
          followerCache.remember(handle, { followers: details.followers }, Date.now());
        }
      } else if (handle) {
        const result = await profileMetadata(res, handle);
        if (signal.aborted) return;
        followerCache.remember(handle, result, Date.now());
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

  function stat(label: string, value: string): HTMLSpanElement {
    const row = span("row", "");
    row.append(span("label", label), span("value", value));
    return row;
  }

  function fillBadge(badge: HTMLElement, code: string, m: FeedMedia): void {
    const profile = followersFor(m);
    const checked = checkedViews.get(code);
    const hidden = m.viewsHidden || checked === "hidden";
    const views = hidden ? null : m.views ?? checked ?? null;
    const followers = profile?.followers;
    const verdict = feedVerdict(views, followers ?? null, profile?.roundingUnit);
    const waiting = Date.now() >= backoffUntil;
    const pendingViews = views == null && !m.viewsHidden && m.pk && !checkedViews.has(code) && waiting;
    const followerText = followers != null ? formatCount(followers) : !profile && waiting ? "…" : "Unavailable";
    const viewText = pendingViews ? "…" : feedViewsLabel(views, hidden);
    const label = verdict.multiple == null ? "" : formatMultiple(verdict.multiple);
    const roundedUp = verdict.isBelow && label === formatMultiple(OUTLIER_MULTIPLIER);
    const multiple = roundedUp ? "<" + OUTLIER_MULTIPLIER + "×" : label;
    const status = verdict.isOutlier ? "OUTLIER" : verdict.isBelow ? "Not an outlier" : "";
    // Scroll frames usually change only the position. Keep the same text nodes.
    const content = [followerText, viewText, multiple, status].join("|");
    if (badge.dataset.content === content) return;
    badge.dataset.content = content;
    const parts = [stat("Followers", followerText), stat("Views", viewText)];
    if (multiple) {
      const result = span("row result", "");
      result.append(span("multiple", multiple));
      if (status) result.append(span(verdict.isOutlier ? "outlier" : "status", status));
      parts.push(result);
    }
    badge.replaceChildren(...parts);
  }

  function position(badge: HTMLElement, layout: ReturnType<typeof statsPlacement>): void {
    badge.classList.toggle("compact", layout.compact);
    badge.classList.toggle("narrow", !layout.compact && layout.width < 166);
    badge.style.transform = `translate(${Math.round(layout.left)}px, ${Math.round(layout.top)}px)`;
    badge.style.width = layout.compact ? "max-content" : layout.width + "px";
    badge.style.maxWidth = layout.width + "px";
    badge.style.clipPath = `inset(${layout.clipTop}px 0 max(0px, 100% - ${layout.height}px) 0)`;
  }

  // Discover new posts on the next frame. The slower sweep catches late Instagram data,
  // replaced videos and URL changes without scanning the Relay store on every scroll event.
  function schedulePaint(): void {
    if (frame == null) frame = requestAnimationFrame(function () {
      frame = null;
      render(false);
    });
  }

  function sweep(): void {
    if (!enabled) return;
    railLinks = null;
    followerCache.prune(Date.now());
    render(true);
  }

  // The Home suggestions column has padding. Measure its links, including the footer,
  // independently of post width. Reuse the selection across scroll frames.
  function measureRail(): DOMRect[] {
    if (!railLinks || railLinkCount !== document.links.length) {
      railLinkCount = document.links.length;
      railLinks = Array.from(document.querySelectorAll("a[href]:not(article a)"));
    }
    return railLinks.map(link => link.getBoundingClientRect());
  }

  function render(refresh: boolean): void {
    if (!enabled || document.hidden) return;
    const urlCode = mediaCode(window.location.pathname);
    const viewportWidth = document.documentElement.clientWidth;
    const visible = [];
    for (const video of document.getElementsByTagName("video")) {
      const bounds = visibleVideo(video);
      if (bounds) visible.push({ video, bounds });
    }
    // Give the most visible post first use of a free lookup slot.
    visible.sort((a, b) => b.bounds.area - a.bounds.area);
    const placed = [];
    const codes = new Set<string>();
    let rail: DOMRect[] | undefined;
    for (const { video, bounds } of visible) {
      const hit = videoIdentity(video, urlCode, visible[0]!.video);
      if (!hit) continue;
      if (hit.inArticle) rail ??= measureRail();
      const layout = statsPlacement(bounds, hit.inArticle, viewportWidth, rail);
      // Don't spend a lookup on a post whose stats have already scrolled away.
      if (layout.clipTop >= MAX_CARD_HEIGHT || layout.height <= 0) continue;
      placed.push({ video, code: hit.code, layout });
      codes.add(hit.code);
    }
    for (const code of media.keys()) {
      if (!codes.has(code)) media.delete(code);
    }
    const needed = Array.from(codes).filter(code => refresh || !media.has(code));
    if (!codes.size && !badges.size) return;
    const root = ensureLayer();
    if (needed.length) {
      const fresh = requestFeedMedia(root.host, needed);
      for (const code of needed) media.set(code, fresh[code] ?? media.get(code));
    }
    const keep = new Set<HTMLVideoElement>();
    for (const { video, code, layout } of placed) {
      const m = media.get(code);
      if (!m || (!m.isVideo && m.views == null)) continue;
      void lookupMissing(code, m);
      if (!video.isConnected) continue;
      let badge = badges.get(video);
      if (!badge) {
        badge = document.createElement("div");
        badge.className = "badge";
        root.layer.appendChild(badge);
        badges.set(video, badge);
      }
      fillBadge(badge, code, m);
      position(badge, layout);
      keep.add(video);
    }
    badges.forEach(function (badge, video) {
      if (!keep.has(video)) {
        badge.remove();
        badges.delete(video);
      }
    });
  }

  // ── Wiring ──────────────────────────────────────────────────────────────
  function applyEnabled(next: boolean): void {
    if (enabled === next && generation !== 0) return;
    const session = ++generation;
    enabled = next;
    if (!enabled) {
      if (session > 1) document.dispatchEvent(new CustomEvent(STOP_FEED_BRIDGE));
      lookup?.abort();
      lookup = null;
      if (sweepTimer != null) window.clearInterval(sweepTimer);
      if (frame != null) cancelAnimationFrame(frame);
      if (retryTimer != null) window.clearTimeout(retryTimer);
      sweepTimer = retryTimer = frame = null;
      document.removeEventListener("playing", schedulePaint, true);
      document.removeEventListener("visibilitychange", schedulePaint);
      window.removeEventListener("scroll", schedulePaint, true);
      window.removeEventListener("resize", schedulePaint);
      media.clear();
      checkedViews.clear();
      followerCache.clear();
      clearAll();
      return;
    }

    chrome.storage.local.get(FEED_BACKOFF_KEY).then(function (stored) {
      if (session === generation) adoptBackoff(stored[FEED_BACKOFF_KEY]);
    }).catch(function () {
      // Storage may be unavailable while the tab is closing.
    }).then(async function () {
      if (session !== generation || !enabled) return;
      const ready = await chrome.runtime.sendMessage({ type: START_FEED_BRIDGE });
      // Turning off while injection was pending must also remove the late listener.
      if (!enabled) document.dispatchEvent(new CustomEvent(STOP_FEED_BRIDGE));
      if (session !== generation || !enabled || ready !== true) return;
      document.addEventListener("playing", schedulePaint, true);
      document.addEventListener("visibilitychange", schedulePaint);
      window.addEventListener("scroll", schedulePaint, { passive: true, capture: true });
      window.addEventListener("resize", schedulePaint, { passive: true });
      sweepTimer = window.setInterval(sweep, SWEEP_MS);
      sweep();
    }).catch(function () {
      // The document or extension may have gone away during injection.
    });
  }

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== "local") return;
    if (FEED_OVERLAY_KEY in changes) applyEnabled(changes[FEED_OVERLAY_KEY]!.newValue === true);
    if (enabled) adoptBackoff(changes[FEED_BACKOFF_KEY]?.newValue);
  });
  chrome.storage.local.get(FEED_OVERLAY_KEY).then(function (stored) {
    // A change event can arrive before this initial read returns.
    if (generation === 0) applyEnabled(stored[FEED_OVERLAY_KEY] === true);
  }).catch(function () {
    // Without the preference we have no consent to read the page.
  });
}

init();
