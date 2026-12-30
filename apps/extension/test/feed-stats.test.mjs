import test from "node:test";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { loadModule, tempDirPath } from "./load-module.mjs";

const load = () => loadModule("src/shared/feed-stats.ts");

test("mediaCode reads post, reel and viewer paths, not audio pages", async () => {
  const { mediaCode } = await load();
  assert.equal(mediaCode("/p/DhBEB3KTRa6/"), "DhBEB3KTRa6");
  assert.equal(mediaCode("/reel/DhBEB3KTRa6/"), "DhBEB3KTRa6");
  assert.equal(mediaCode("/reels/DhBEB3KTRa6/"), "DhBEB3KTRa6");
  assert.equal(mediaCode("/sabrina_ramonov/reel/DhBEB3KTRa6/?igsh=x"), "DhBEB3KTRa6");
  assert.equal(mediaCode("https://www.instagram.com/p/C_x-1Ab/"), "C_x-1Ab");
  assert.equal(mediaCode("/reels/audio/123456789/"), null);
  assert.equal(mediaCode("/reels/"), null);
  assert.equal(mediaCode("/sabrina_ramonov/"), null);
});

test("a missing view count is only called hidden with an explicit flag", async () => {
  const { feedViewsLabel } = await load();
  assert.equal(feedViewsLabel(null, false), "Unavailable");
  assert.equal(feedViewsLabel(null, true), "Hidden");
  assert.equal(feedViewsLabel(0, false), "0");
  assert.equal(feedViewsLabel(12500, false), "12.5K");
});

test("feedVerdict flags 5× and more as an outlier", async () => {
  const { feedVerdict } = await load();
  assert.deepEqual(feedVerdict(50_000, 10_000), { multiple: 5, isOutlier: true, isBelow: false });
  assert.deepEqual(feedVerdict(49_999, 10_000), { multiple: 4.9999, isOutlier: false, isBelow: true });
  assert.deepEqual(feedVerdict(null, 10_000), { multiple: null, isOutlier: false, isBelow: false });
  assert.deepEqual(feedVerdict(1_000, null), { multiple: null, isOutlier: false, isBelow: false });
  assert.deepEqual(feedVerdict(1_000, 0), { multiple: null, isOutlier: false, isBelow: false });
});

test("the tab reuses matching counts for a day and misses for an hour, then prunes both", async () => {
  const { FollowerCache, FOLLOWER_TTL_MS, FOLLOWER_MISS_TTL_MS } = await load();
  const cache = new FollowerCache();
  cache.remember("creator", { followers: 1200000, roundingUnit: 100000 }, 0);
  cache.remember("miss", null, 0);
  assert.equal(cache.get("miss", FOLLOWER_MISS_TTL_MS - 1).followers, null);
  assert.equal(cache.get("miss", FOLLOWER_MISS_TTL_MS), undefined);
  cache.prune(FOLLOWER_MISS_TTL_MS);
  assert.equal(cache.get("miss", 0), undefined);
  assert.equal(cache.get("creator", FOLLOWER_TTL_MS - 1).roundingUnit, 100000);
  assert.equal(cache.get("creator", FOLLOWER_TTL_MS), undefined);
  cache.prune(FOLLOWER_TTL_MS);
  assert.equal(cache.get("creator", 0), undefined);
});

test("the tab evicts the oldest lookup and clears all counts on disable", async () => {
  const { FollowerCache } = await load();
  const cache = new FollowerCache(2);
  cache.remember("a", { followers: 1 }, 0);
  cache.remember("b", { followers: 2 }, 1);
  cache.remember("a", { followers: 3 }, 2);
  cache.remember("c", null, 3);
  assert.equal(cache.get("a", 4).followers, 3);
  assert.equal(cache.get("b", 4), undefined);
  cache.clear();
  assert.equal(cache.get("a", 4), undefined);
  assert.equal(cache.get("c", 4), undefined);
});

test("profile metadata must identify the creator and an unambiguous follower count", async () => {
  const { profileCount, profileMetadata } = await loadModule("src/shared/feed-lookups.ts");
  const owner = "Someone (@Example)";
  assert.deepEqual(profileCount("10,000 Followers, 40 Following", "example", owner), { followers: 10000 });
  assert.deepEqual(profileCount("12 345 abonnés", "example", owner), { followers: 12345 });
  assert.deepEqual(profileCount("1,2 M seguidores", "example", owner), { followers: 1200000, roundingUnit: 100000 });
  assert.deepEqual(profileCount("1.2M Followers - " + owner, "example"), { followers: 1200000, roundingUnit: 100000 });
  assert.equal(profileCount("12.34 Followers", "example", owner), null);
  assert.equal(profileCount("5 Following, 2 Posts", "example", owner), null);
  assert.equal(profileCount("15 Followers", "another", owner), null);
  assert.equal(profileCount("15 Followers", "example"), null);
  assert.equal(await profileMetadata({ ok: false, status: 404 }, "example"), null);
  assert.equal(await profileMetadata({ ok: true, redirected: true, body: {} }, "example"), null);
  assert.equal(await profileMetadata({ ok: true, url: "https://www.instagram.com/another/", body: {} }, "example"), null);
});

test("rounded follower counts cannot earn a definitive tag near the boundary", async () => {
  const { feedVerdict } = await load();
  assert.deepEqual(feedVerdict(6000000, 1200000, 100000), { multiple: 5, isOutlier: false, isBelow: false });
  assert.equal(feedVerdict(5499999, 1200000, 100000).isBelow, true);
  assert.equal(feedVerdict(5500000, 1200000, 100000).isBelow, false);
  assert.equal(feedVerdict(6500000, 1200000, 100000).isOutlier, true);
  assert.equal(feedVerdict(6000000, 1200000).isOutlier, true);
});

test("media fallback checks video identity and skips hidden counts", async () => {
  const { mediaDetails, retryDelay, LOOKUP_BACKOFF_MS } = await loadModule("src/shared/feed-lookups.ts");
  const read = data => mediaDetails({ items: [{ code: "abc", pk: "123", play_count: 456, ...data }] }, "abc", "123", "creator")?.views ?? null;
  assert.equal(read({}), 456);
  assert.equal(read({ play_count: null, ig_play_count: 789 }), 789);
  assert.equal(read({ code: "xyz" }), null);
  assert.equal(read({ pk: "124" }), null);
  assert.equal(read({ like_and_view_counts_disabled: true }), "hidden");
  assert.equal(retryDelay("1200", 0), 1200000);
  assert.equal(retryDelay(new Date(1500000).toUTCString(), 0), 1500000);
  assert.equal(retryDelay(null, 0), LOOKUP_BACKOFF_MS);
});

test("Retry-After caps both seconds and HTTP dates at 24 hours", async () => {
  const { retryDelay } = await loadModule("src/shared/feed-lookups.ts");
  const day = 86_400_000;
  assert.equal(retryDelay("31536000", 0), day);
  assert.equal(retryDelay("9".repeat(400), 0), day);
  assert.equal(retryDelay(new Date(day * 365).toUTCString(), 0), day);
});

test.after(async () => {
  await rm(tempDirPath, { recursive: true, force: true });
});
