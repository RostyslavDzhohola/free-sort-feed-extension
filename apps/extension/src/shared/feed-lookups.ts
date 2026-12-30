import { toCount } from "./relay";

export interface ProfileCount {
  followers: number | null;
  /** One displayed unit, e.g. 100,000 for 1.2M. Missing means an exact count. */
  roundingUnit?: number;
}

export function viewCount(item: Record<string, unknown>): number | null {
  return toCount(item.play_count) ?? toCount(item.ig_play_count) ?? toCount(item.view_count);
}

/** Reuse a count from the same response only if both the post and creator match. */
export function mediaDetails(json: unknown, code: string, pk: string, handle?: string) {
  const item = (json as { items?: Record<string, unknown>[] } | null)?.items?.[0];
  if (!item || item.code !== code || String(item.pk) !== pk) return null;
  const user = item.user as Record<string, unknown> | undefined;
  const match = handle && typeof user?.username === "string" && user.username.toLowerCase() === handle;
  return {
    views: item.like_and_view_counts_disabled === true ? "hidden" as const : viewCount(item),
    followers: match ? toCount(user.follower_count) : null,
  };
}

// Parse only a leading count explicitly labeled as followers. Never infer it from a
// following/post count or guess the meaning of a localized separator.
export function profileCount(description: string, handle: string, title = ""): ProfileCount | null {
  const owner = (title + " " + description).match(/\(@([a-z0-9._]+)\)/i);
  if (!owner || owner[1]!.toLowerCase() !== handle.toLowerCase()) return null;
  const match = description.trim().match(/^([\d.,\s]+?)\s*(mil|[KMB])?\s+(followers?|seguidores|abonnés|follower:innen)(?=[\s,.·-]|$)/i);
  if (!match) return null;
  const digits = match[1]!.trim();
  const suffix = match[2]?.toUpperCase();
  if (!suffix) {
    if (!/^(?:\d+|\d{1,3}([.,\s])\d{3}(?:\1\d{3})*)$/.test(digits)) return null;
    const followers = Number(digits.replace(/\D/g, ""));
    return Number.isSafeInteger(followers) ? { followers } : null;
  }
  const decimal = digits.match(/^\d+(?:[.,](\d{1,2}))?$/);
  if (!decimal) return null;
  const scale = suffix === "B" ? 1e9 : suffix === "M" ? 1e6 : 1e3;
  const followers = Math.round(Number(digits.replace(",", ".")) * scale);
  if (!Number.isSafeInteger(followers) || followers <= 0) return null;
  return { followers, roundingUnit: scale / 10 ** (decimal[1]?.length ?? 0) };
}

/** Read a bounded prefix, then cancel the stream. Do not load a profile's assets or posts. */
export async function profileMetadata(response: Response, handle: string): Promise<ProfileCount | null> {
  if (!response.ok || response.redirected || !response.body) return null;
  const url = new URL(response.url);
  if (url.origin !== "https://www.instagram.com" || url.pathname.toLowerCase() !== "/" + handle + "/") return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let html = "";
  let remaining = 256 * 1024;
  try {
    const hasDescription = /<meta\s[^>]*["']og:description["'][^>]*>/i;
    const hasTitle = /<meta\s[^>]*["']og:title["'][^>]*>/i;
    while (remaining > 0) {
      const { done, value } = await reader.read();
      if (done) break;
      html += decoder.decode(value.subarray(0, remaining), { stream: true });
      remaining -= value.byteLength;
      if (/<\/head\s*>/i.test(html) || (hasDescription.test(html) && hasTitle.test(html))) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  // Parse just the two metadata tags in an inert fragment. Never insert page HTML into the DOM.
  const tags = html.match(/<meta\s[^>]*["']og:(?:description|title)["'][^>]*>/gi) ?? [];
  const template = document.createElement("template");
  template.innerHTML = tags.join("");
  const get = (name: string) => template.content.querySelector('meta[property="og:' + name + '"]')?.getAttribute("content") ?? "";
  return profileCount(get("description"), handle, get("title"));
}

export const LOOKUP_GAP_MS = 1500;
export const LOOKUP_BACKOFF_MS = 10 * 60 * 1000;
export const MAX_BACKOFF_MS = 24 * 60 * 60 * 1000;

export function retryDelay(header: string | null, now: number): number {
  const delay = header && /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header ?? "") - now;
  return Number.isNaN(delay) ? LOOKUP_BACKOFF_MS : Math.min(MAX_BACKOFF_MS, Math.max(LOOKUP_BACKOFF_MS, delay));
}
