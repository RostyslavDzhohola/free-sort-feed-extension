import test from "node:test";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { loadModule, tempDirPath } from "./load-module.mjs";

const { tileCount, overlayReader } = await loadModule("src/shared/tile-counts.ts");
const { scanSummary, engagementMinimum } = await loadModule("src/shared/scan-summary.ts");
const { buildEmptyStateCopy } = await loadModule("src/shared/empty-state-copy.ts");
const { estimateMark } = await loadModule("src/shared/videos.ts");
const { buildSavedCsv } = await loadModule("src/shared/export-csv.ts");

test("tile counts keep groups intact and distinguish zero, rounded and unknown", () => {
  for (const value of ["12 345", "12\u00a0345", "12\u202f345", "12.345", "12,345"]) {
    assert.deepEqual(tileCount(value), { value: 12345, estimated: false });
  }
  assert.deepEqual(tileCount("0"), { value: 0, estimated: false });
  assert.deepEqual(tileCount("1,2 M"), { value: 1200000, estimated: true });
  for (const value of [null, "", "12 34", "12..3K", "2 likes 3 comments", "—"]) {
    assert.deepEqual(tileCount(value), { value: null, estimated: false });
  }
});

test("comment-only overlays use labels or a paired icon on the same grid, never the first position", () => {
  const pair = [{ icon: "heart", text: "1K" }, { icon: "bubble", text: "3" }];
  const single = [{ icon: "bubble", text: "0" }];
  const read = overlayReader([single, pair]);
  assert.deepEqual(read(single), { likes: tileCount(), comments: tileCount("0") });
  assert.deepEqual(read(pair), { likes: tileCount("1K"), comments: tileCount("3") });
  assert.deepEqual(read([{ role: "comments", text: "73" }]), { likes: tileCount(), comments: tileCount("73") });
  assert.deepEqual(read([{ icon: "heart", text: "17" }]), { likes: tileCount("17"), comments: tileCount() });
  assert.deepEqual(read([{ text: "73" }]), { likes: tileCount(), comments: tileCount() });
  assert.deepEqual(overlayReader([])(single), { likes: tileCount(), comments: tileCount() });
});

test("conflicting icons stay unknown and explicit labels work in reverse order", () => {
  const group = [{ icon: "same", text: "3" }, { icon: "same", text: "7" }];
  const read = overlayReader([group]);
  assert.deepEqual(read([group[0]]), { likes: tileCount(), comments: tileCount() });
  assert.deepEqual(read([{ role: "comments", text: "4" }, { role: "likes", text: "7" }]),
    { likes: tileCount("7"), comments: tileCount("4") });
});

test("one labelled member identifies the other even when the bubble appears first", () => {
  const pair = [{ icon: "bubble", text: "6", role: "comments" }, { icon: "heart", text: "87" }];
  const read = overlayReader([pair]);
  assert.deepEqual(read(pair), { likes: tileCount("87"), comments: tileCount("6") });
  assert.deepEqual(read([pair[1]]), { likes: tileCount("87"), comments: tileCount() });
});

test("estimates survive Library export and mark only affected metrics", () => {
  const entry = { views: 12345, likes: 1200, comments: 0, estimated: ["likes"], url: "https://example.test/", savedAt: "today" };
  assert.equal(estimateMark(entry, "multiple"), "");
  assert.equal(estimateMark(entry, "likes"), "≈");
  assert.equal(estimateMark(entry, "engagement"), "≈");
  assert.equal(estimateMark({ ...entry, comments: null }, "engagement"), "");
  const [header, row] = buildSavedCsv([entry], { exportedAt: "today" }).split("\n");
  assert.equal(header.split(",").at(-1), "estimated_fields");
  assert.equal(row.split(",").at(-1), "likes");
});

test("completed scans report collection limits separately from unreadable or filtered counts", () => {
  const state = { status: "done", scannedCount: 12, scanLimit: 100, outliers: [], filterMode: "ratio5x",
    followers: 100, threshold: 500, stopReason: "stalled", readableViews: 0 };
  assert.match(scanSummary(state), /12 of 100 loaded.*No more videos loaded.*0 of 12/);
  assert.match(buildEmptyStateCopy(state).title, /Couldn’t read/);
  assert.match(buildEmptyStateCopy({ ...state, readableViews: 3 }).title, /among videos with readable/);
  assert.match(buildEmptyStateCopy({ ...state, readableViews: 12 }).title, /hit the 5×/);
  assert.match(scanSummary({ ...state, stopReason: "stopped" }), /Stopped manually/);
  assert.match(scanSummary({ ...state, stopReason: "site" }), /couldn’t load more/);
  assert.match(scanSummary({ ...state, stopReason: "safety" }), /Scroll limit/);
  assert.match(scanSummary({ ...state, stopReason: "limit", scanLimit: 12, missingEngagement: 3 }), /Scan limit reached.*3 skipped/);
  assert.equal(scanSummary({ ...state, status: "scanning" }), "");
  assert.equal(scanSummary({ status: "done", scannedCount: 1, outliers: [] }), "");
});

test("only positive, safe integer minimums activate a filter", () => {
  for (const value of [0, -5, 2.1, NaN, Infinity, 1e20, "8", undefined]) assert.equal(engagementMinimum(value), 0);
  assert.equal(engagementMinimum(75), 75);
});

test.after(() => rm(tempDirPath, { recursive: true, force: true }));
