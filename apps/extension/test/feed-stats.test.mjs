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
  assert.equal(feedViewsLabel(null, false), "Views unavailable");
  assert.equal(feedViewsLabel(null, true), "Views hidden");
  assert.equal(feedViewsLabel(0, false), "0 views");
  assert.equal(feedViewsLabel(12500, false), "12.5K views");
});

test("feedVerdict flags 5× and more as an outlier", async () => {
  const { feedVerdict } = await load();
  assert.deepEqual(feedVerdict(50_000, 10_000), { multiple: 5, isOutlier: true });
  assert.deepEqual(feedVerdict(49_999, 10_000), { multiple: 4.9999, isOutlier: false });
  assert.deepEqual(feedVerdict(null, 10_000), { multiple: null, isOutlier: false });
  assert.deepEqual(feedVerdict(1_000, null), { multiple: null, isOutlier: false });
  assert.deepEqual(feedVerdict(1_000, 0), { multiple: null, isOutlier: false });
});

test("follower cache: found counts last a day, misses an hour; prune keeps the newest", async () => {
  const { isFresh, pruneFollowerCache, FOLLOWER_TTL_MS, FOLLOWER_MISS_TTL_MS } = await load();
  const now = 10_000_000_000;
  assert.equal(isFresh({ followers: 5, at: now - FOLLOWER_TTL_MS + 1 }, now), true);
  assert.equal(isFresh({ followers: 5, at: now - FOLLOWER_TTL_MS }, now), false);
  assert.equal(isFresh({ followers: null, at: now - FOLLOWER_MISS_TTL_MS + 1 }, now), true);
  assert.equal(isFresh({ followers: null, at: now - FOLLOWER_MISS_TTL_MS }, now), false);
  assert.equal(isFresh(undefined, now), false);
  const pruned = pruneFollowerCache(
    { a: { followers: 1, at: now - 3 }, b: { followers: 2, at: now - 1 }, c: { followers: 3, at: now - 2 }, old: { followers: 4, at: 0 } },
    now,
    2
  );
  assert.deepEqual(Object.keys(pruned).sort(), ["b", "c"]);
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
  assert.deepEqual(feedVerdict(6000000, 1200000, 100000), { multiple: 5, isOutlier: false });
  assert.equal(feedVerdict(6500000, 1200000, 100000).isOutlier, true);
  assert.equal(feedVerdict(6000000, 1200000).isOutlier, true);
});

test("media fallback checks video identity and skips hidden counts", async () => {
  const { mediaViews, retryDelay, LOOKUP_BACKOFF_MS } = await loadModule("src/shared/feed-lookups.ts");
  const read = data => mediaViews({ items: [{ code: "abc", pk: "123", play_count: 456, ...data }] }, "abc", "123");
  assert.equal(read({}), 456);
  assert.equal(read({ play_count: null, ig_play_count: 789 }), 789);
  assert.equal(read({ code: "xyz" }), null);
  assert.equal(read({ pk: "124" }), null);
  assert.equal(read({ like_and_view_counts_disabled: true }), "hidden");
  assert.equal(retryDelay("1200", 0), 1200000);
  assert.equal(retryDelay(new Date(1500000).toUTCString(), 0), 1500000);
  assert.equal(retryDelay(null, 0), LOOKUP_BACKOFF_MS);
});

test("mergeFollowerCache keeps the newer lookup per creator", async () => {
  const { mergeFollowerCache } = await load();
  const merged = mergeFollowerCache(
    { alice: { followers: 1, at: 10 }, bob: { followers: 2, at: 30 } },
    { bob: { followers: 3, at: 20 }, carol: { followers: 4, at: 5 }, alice: { followers: 9, at: 11 } }
  );
  assert.deepEqual(merged, { alice: { followers: 9, at: 11 }, bob: { followers: 2, at: 30 }, carol: { followers: 4, at: 5 } });
});

test.after(async () => {
  await rm(tempDirPath, { recursive: true, force: true });
});
