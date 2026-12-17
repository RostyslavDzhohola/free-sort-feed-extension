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

test("followersFromProfileInfo reads web_profile_info", async () => {
  const { followersFromProfileInfo } = await load();
  assert.equal(followersFromProfileInfo({ data: { user: { edge_followed_by: { count: 1114 } } } }), 1114);
  assert.equal(followersFromProfileInfo({ data: { user: { follower_count: 7 } } }), 7);
  assert.equal(followersFromProfileInfo({ data: { user: null } }), null);
  assert.equal(followersFromProfileInfo(null), null);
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
