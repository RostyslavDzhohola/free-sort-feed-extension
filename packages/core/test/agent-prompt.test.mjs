import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.mjs";

import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { extractStoreRelease } from "./store-release.mjs";

const core = await loadTs("../src/index.ts");
const ext = await loadTs(pathToFileURL(join(extractStoreRelease(), "shared/agent-prompt.ts")).href);

test("the Prompt button matches the extension's", () => {
  const report = "Outliers report for @sample.studio on Instagram (92,000 views, sorted by views ↓)\n\n#1 | 120K views | 6.5×\nhttps://www.instagram.com/sample.studio/reel/A/";
  for (const platform of ["instagram", "tiktok", undefined]) {
    for (const handle of ["sample.studio", null]) {
      for (const followers of [18_400, null, 0]) {
        for (const [shownCount, scannedCount] of [[3, 36], [36, 36], [1, 1], [1, 9]]) {
          const input = { platform, handle, followers, shownCount, scannedCount, report };
          assert.equal(core.buildAgentPrompt(input), ext.buildAgentPrompt(input), JSON.stringify(input));
        }
      }
    }
  }
});
