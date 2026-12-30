// The feed overlay's pure rules: which post a link points at, how a video compares with its
// creator's followers, and how long a looked-up follower count stays good.
import type { ProfileCount } from "./feed-lookups";
import { formatCount, OUTLIER_MULTIPLIER } from "./videos";

/** Instagram media shortcode in a post, reel or viewer path; null for audio pages and others. */
export function mediaCode(path: string): string | null {
  const m = path.match(/\/(?:p|reels?|tv)\/([A-Za-z0-9_-]{5,})(?:\/|$|\?)/);
  if (!m || m[1] === "audio") return null;
  return m[1]!;
}

/** Absence in this page's response is not evidence that the creator hid the count. */
export function feedViewsLabel(views: number | null, hidden: boolean): string {
  if (views != null) return formatCount(views);
  return hidden ? "Hidden" : "Unavailable";
}

export interface FeedVerdict {
  /** Views ÷ followers, or null when either is unknown. */
  multiple: number | null;
  isOutlier: boolean;
  /** False when a rounded follower count could fall on either side of 5×. */
  isBelow: boolean;
}

export function feedVerdict(views: number | null, followers: number | null, roundingUnit = 0): FeedVerdict {
  if (views == null || !Number.isFinite(views) || followers == null || !(followers > 0)) {
    return { multiple: null, isOutlier: false, isBelow: false };
  }
  const multiple = views / followers;
  return {
    multiple,
    isOutlier: views >= OUTLIER_MULTIPLIER * (followers + roundingUnit),
    isBelow: views < OUTLIER_MULTIPLIER * (followers - roundingUnit),
  };
}

export const FOLLOWER_TTL_MS = 24 * 60 * 60 * 1000;
export const FOLLOWER_MISS_TTL_MS = 60 * 60 * 1000;

/** Only this document can reuse a lookup. No creator data goes into extension storage. */
export class FollowerCache {
  private readonly entries = new Map<string, ProfileCount & { expiresAt: number }>();
  private nextExpiry = Infinity;

  constructor(private readonly max = 3000) {}

  get(handle: string, now: number): ProfileCount | undefined {
    const entry = this.entries.get(handle);
    return entry && now < entry.expiresAt ? entry : undefined;
  }

  remember(handle: string, count: ProfileCount | null, now: number): void {
    const expiresAt = now + (count?.followers == null ? FOLLOWER_MISS_TTL_MS : FOLLOWER_TTL_MS);
    this.entries.delete(handle);
    if (this.entries.size >= this.max) this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(handle, { followers: null, ...count, expiresAt });
    this.nextExpiry = Math.min(this.nextExpiry, expiresAt);
  }

  prune(now: number): void {
    if (now < this.nextExpiry) return;
    this.nextExpiry = Infinity;
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key);
      else this.nextExpiry = Math.min(this.nextExpiry, entry.expiresAt);
    }
  }

  clear(): void {
    this.entries.clear();
    this.nextExpiry = Infinity;
  }
}
