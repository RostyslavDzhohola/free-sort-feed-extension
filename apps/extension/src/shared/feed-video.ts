import { mediaCode } from "./feed-stats";

const MIN_VIDEO_WIDTH = 160;

/** A link on the video itself is stronger evidence than a changing Reels URL. */
export function videoIdentity(video: HTMLVideoElement, urlCode: string | null, largest: HTMLVideoElement | null) {
  const article = video.closest("article");
  const direct = mediaCode(video.closest("a[href]")?.getAttribute("href") ?? "");
  if (article) {
    const codes = new Set<string>();
    for (const link of article.querySelectorAll("a[href]")) {
      const code = mediaCode(link.getAttribute("href") ?? "");
      if (code) codes.add(code);
    }
    if (codes.size > 1 && !direct) return null;
    const local = direct ?? codes.values().next().value;
    if (local) return { code: local, inArticle: true };
  }
  if (video !== largest) return null;
  // During the transition between Reels, wait until the address catches up.
  if (direct && urlCode && direct !== urlCode) return null;
  const code = direct ?? urlCode;
  return code ? { code, inArticle: !!article } : null;
}

/** Restrict both requests and badge placement to the visible part of a video. */
export function visibleVideo(video: HTMLVideoElement) {
  const rect = video.getBoundingClientRect();
  // Keep the media origin separate from the viewport and scrollport clipping edges.
  let videoTop = rect.top;
  let top = Math.max(0, rect.top);
  let bottom = Math.min(window.innerHeight, rect.bottom);
  let left = Math.max(0, rect.left);
  let right = Math.min(window.innerWidth, rect.right);
  if (right - left < MIN_VIDEO_WIDTH || bottom - top < 44) return null;
  if (!video.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
  for (let el = video.parentElement; el && el !== document.body; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.display === "contents" || (style.overflowX === "visible" && style.overflowY === "visible")) continue;
    const bounds = el.getBoundingClientRect();
    if (style.overflowY !== "visible") {
      if (style.overflowY === "hidden" || style.overflowY === "clip") {
        // A post can crop a portrait video to a shorter frame.
        if (bounds.height < rect.height && el.scrollTop === 0) videoTop = Math.max(videoTop, bounds.top);
      }
      top = Math.max(top, bounds.top);
      bottom = Math.min(bottom, bounds.bottom);
    }
    if (style.overflowX !== "visible") {
      left = Math.max(left, bounds.left);
      right = Math.min(right, bounds.right);
    }
    if (right - left < MIN_VIDEO_WIDTH || bottom - top < 44) return null;
  }
  return { top, bottom, left, width: right - left, area: (right - left) * (bottom - top), videoTop };
}

type VideoBounds = NonNullable<ReturnType<typeof visibleVideo>>;

// Allow for wrapped values and verdicts in a narrow gutter.
export const MAX_CARD_HEIGHT = 180;

/** The card scrolls off with its post. Leave room for the Reels action rail. */
export function statsPlacement(bounds: VideoBounds, inArticle: boolean, viewportWidth: number, rail: DOMRect[] = []) {
  const right = bounds.left + bounds.width;
  const side = right + (inArticle ? 16 : 76);
  let limit = viewportWidth - 8;
  if (inArticle) {
    for (const link of rail) {
      if (!link.width || !link.height || link.left < right || link.bottom <= bounds.videoTop || link.top >= bounds.videoTop + MAX_CARD_HEIGHT) continue;
      limit = Math.min(limit, link.left - 12);
    }
  }
  const cardWidth = Math.min(184, Math.floor(limit - side));
  const compact = cardWidth < 128;
  const left = compact ? bounds.left + 10 : side;
  const top = bounds.videoTop + (compact ? (inArticle ? 58 : 14) : 0);
  const width = compact ? bounds.width - 20 : cardWidth;
  return { left, top, width, compact, clipTop: Math.max(0, bounds.top - top), height: bounds.bottom - top };
}
