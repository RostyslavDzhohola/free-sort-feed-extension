import test from "node:test";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { loadModule, tempDirPath } from "./load-module.mjs";

const { buildAgentBrief } = await loadModule("src/shared/agent-brief.ts");
const report = "Outliers report for @sample.studio on Instagram (554,480 views, sorted by views ↓)\n\n#1 | 8.5M views | 76.5×\nhttps://www.instagram.com/sample.studio/reel/A/";

test.after(() => rm(tempDirPath, { recursive: true, force: true }));

test("the brief names the profile, the scope and the followers, then carries the list", () => {
  const text = buildAgentBrief({ platform: "instagram", handle: "sample.studio", followers: 110_896, shownCount: 28, scannedCount: 141, report });
  assert.match(text, /^I'm researching @sample\.studio's Instagram Reels to learn what makes them break out\. Below are 28 of the 141 Reels I scanned/);
  assert.match(text, /The account has 110,896 followers; "×" is views divided by followers\./);
  assert.match(text, /Tell me which video is the best and why\./);
  assert.match(text, /Name the format that wins/);
  assert.match(text, /If you can't open the links, work from the numbers/);
  assert.ok(text.endsWith("---\n\n" + report));
});

test("All, TikTok, an unknown profile and no follower count read naturally", () => {
  const text = buildAgentBrief({ platform: "tiktok", handle: null, followers: null, shownCount: 40, scannedCount: 40, report });
  assert.match(text, /^I'm researching a TikTok profile's videos .* Below are all 40 videos I scanned/);
  assert.doesNotMatch(text, /followers;/);
  const ig = buildAgentBrief({ platform: "instagram", handle: null, followers: 0, shownCount: 1, scannedCount: 1, report });
  assert.match(ig, /^I'm researching an Instagram profile's Reels .* Below is the 1 Reel I scanned/);
  assert.match(ig, /1\. Watch the video from its link\./);
  assert.match(ig, /One video can't show a pattern/);
  assert.doesNotMatch(ig, /which video is the best|top videos share/);
  assert.match(buildAgentBrief({ handle: "a", followers: 5, shownCount: 1, scannedCount: 9, report }), /Below is 1 of the 9 Reels I scanned/);
});
