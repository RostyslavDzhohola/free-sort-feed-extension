// The feed overlay's pure rules: which post a link points at, how a video compares with its
// creator's followers, and how long a looked-up follower count stays good.
import { OUTLIER_MULTIPLIER } from "./videos";

/** Instagram media shortcode in a post, reel or viewer path; null for audio pages and others. */
export function mediaCode(path: string): string | null {
  const m = path.match(/\/(?:p|reels?|tv)\/([A-Za-z0-9_-]{5,})(?:\/|$|\?)/);
  if (!m || m[1] === "audio") return null;
  return m[1]!;
}

export interface FeedVerdict {
  /** Views ÷ followers, or null when either is unknown. */
  multiple: number | null;
  isOutlier: boolean;
}

export function feedVerdict(views: number | null, followers: number | null): FeedVerdict {
  if (views == null || !Number.isFinite(views) || followers == null || !(followers > 0)) {
    return { multiple: null, isOutlier: false };
  }
  const multiple = views / followers;
  return { multiple, isOutlier: multiple >= OUTLIER_MULTIPLIER };
}

/** A looked-up follower count, or null when the lookup found no profile. */
export interface FollowerCacheEntry {
  followers: number | null;
  at: number;
}

export const FOLLOWER_TTL_MS = 24 * 60 * 60 * 1000;
/** A failed lookup is tried again sooner than a found one. */
export const FOLLOWER_MISS_TTL_MS = 60 * 60 * 1000;
export const FOLLOWER_CACHE_MAX = 3000;

export function isFresh(entry: FollowerCacheEntry | undefined, now: number): entry is FollowerCacheEntry {
  if (!entry || typeof entry.at !== "number") return false;
  const ttl = entry.followers == null ? FOLLOWER_MISS_TTL_MS : FOLLOWER_TTL_MS;
  return now - entry.at < ttl;
}

/** Drops stale entries, then the oldest past the cap. */
export function pruneFollowerCache(
  cache: Record<string, FollowerCacheEntry>,
  now: number,
  max = FOLLOWER_CACHE_MAX
): Record<string, FollowerCacheEntry> {
  const kept = Object.entries(cache)
    .filter(function ([, e]) {
      return isFresh(e, now);
    })
    .sort(function (a, b) {
      return b[1].at - a[1].at;
    })
    .slice(0, max);
  return Object.fromEntries(kept);
}

/** Both caches in one, the newer lookup winning for a creator in both. */
export function mergeFollowerCache(
  a: Record<string, FollowerCacheEntry>,
  b: Record<string, FollowerCacheEntry>
): Record<string, FollowerCacheEntry> {
  const out: Record<string, FollowerCacheEntry> = { ...a };
  for (const [key, entry] of Object.entries(b)) {
    const have = out[key];
    if (!have || !(have.at >= entry.at)) out[key] = entry;
  }
  return out;
}

/** Follower count in Instagram's web_profile_info response, or null. */
export function followersFromProfileInfo(json: unknown): number | null {
  const user = (json as { data?: { user?: { edge_followed_by?: { count?: unknown }; follower_count?: unknown } } } | null)?.data?.user;
  if (!user) return null;
  const raw = user.edge_followed_by?.count ?? user.follower_count;
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : null;
}
