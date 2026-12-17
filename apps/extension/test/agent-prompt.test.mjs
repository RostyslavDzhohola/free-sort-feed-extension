import test from "node:test";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { loadModule, tempDirPath } from "./load-module.mjs";

const { buildAgentPrompt } = await loadModule("src/shared/agent-prompt.ts");
const report = "Outliers report for @sample.studio on Instagram (554,480 views, sorted by views ↓)\n\n#1 | 8.5M views | 76.5×\nhttps://www.instagram.com/sample.studio/reel/A/";

test.after(() => rm(tempDirPath, { recursive: true, force: true }));

test("the prompt gives the agent a role, the context, the task and an answer format, then the list", () => {
  const text = buildAgentPrompt({ platform: "instagram", handle: "sample.studio", followers: 110_896, shownCount: 28, scannedCount: 141, report });
  assert.match(text, /^You are a short-form video strategist\. Study the Reels below from @sample\.studio on Instagram/);
  assert.match(text, /- Profile: @sample\.studio on Instagram, 110,896 followers/);
  assert.match(text, /- List: 28 of the 141 Reels I scanned with the Outliers Chrome extension, ranked/);
  assert.match(text, /× \(views ÷ followers\)/);
  assert.match(text, /Pick the single best video and explain why it beat the rest\./);
  assert.match(text, /Find the winning format: the hook \(first 3 seconds\)/);
  assert.match(text, /If you can't open links, say so, work from the numbers/);
  assert.match(text, /Answer under these headings: Best video, Winning format, Next 3 videos\./);
  assert.ok(text.endsWith("## Videos\n" + report));
});

test("TikTok, an unknown profile, no follower count and a single video read naturally", () => {
  const tiktok = buildAgentPrompt({ platform: "tiktok", handle: null, followers: null, shownCount: 40, scannedCount: 40, report });
  assert.match(tiktok, /^You are a short-form video strategist\. Study the videos below from a TikTok profile and tell me what makes them break out/);
  assert.match(tiktok, /- Profile: a TikTok profile\n/);
  assert.match(tiktok, /- List: 40 of the 40 videos I scanned/);
  assert.doesNotMatch(tiktok, /followers/);
  const one = buildAgentPrompt({ platform: "instagram", handle: null, followers: 0, shownCount: 1, scannedCount: 9, report });
  assert.match(one, /Study the Reel below from an Instagram profile and tell me what makes it break out, so I can make more like it\./);
  assert.match(one, /- List: 1 of the 9 Reels I scanned/);
  assert.match(one, /One video can't show a pattern/);
  assert.match(one, /Answer under these headings: Why it works, Format, Next 3 videos\./);
  assert.doesNotMatch(one, /best video|top videos share/i);
});
