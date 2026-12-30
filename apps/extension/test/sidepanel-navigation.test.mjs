import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";

// Start the real panel handlers with a finished scan instead of running Chrome's startup sequence.
const source = await readFile(new URL("../src/sidepanel.ts", import.meta.url), "utf8");
const bundle = await build({
  stdin: {
    loader: "ts",
    resolveDir: "src",
    contents: source.replace(/^init\(\);$/m, `
      cachedTabId = 1;
      lastKnownProfileRef = getProfileRef(initialUrl);
      lastKnownProfile = profileKey(lastKnownProfileRef);
      currentRenderedState = initialScan;
      globalThis.navigate = url => handleNavigation({ tabId: 1, url }, bindGeneration);
      globalThis.shareable = getShareableState;
    `),
  },
  bundle: true,
  write: false,
  define: { __OUTLIERS_WATCH__: "false" },
});

function startPanel(initialUrl) {
  const cleanup = Promise.withResolvers();
  const elements = new Map();
  const createElement = () => ({
    style: {},
    setAttribute(key, value) { this[key] = value; },
    getAttribute(key) { return this[key] ?? null; },
    addEventListener(type, fn) { this[type] = fn; },
    appendChild() {},
  });
  const getElementById = id => {
    if (!elements.has(id)) elements.set(id, createElement());
    return elements.get(id);
  };
  let onMessage;
  const panel = {
    URL,
    initialUrl,
    initialScan: { status: "done", platform: "instagram", profileHandle: "first", scannedCount: 1,
      outliers: [{ views: 100, url: "https://www.instagram.com/reel/ABC/" }] },
    navigator: { clipboard: { async writeText(text) { panel.copied = text; } } },
    document: { getElementById, createElement, createTextNode() {}, querySelectorAll: () => [], addEventListener() {} },
    chrome: {
      storage: { local: { async get() { return {}; } }, onChanged: { addListener() {} } },
      runtime: { onMessage: { addListener(fn) { onMessage = fn; } } },
      scripting: { executeScript: () => cleanup.promise },
    },
  };
  runInNewContext(bundle.outputFiles[0].text, panel);
  return { panel, getElementById, onMessage, cleanup };
}

test("reopening on a Reel uses the retained scan's handle in Copy and Prompt", () => {
  const { panel, getElementById } = startPanel("https://www.instagram.com/reel/ABC/");
  getElementById("copy-outliers-btn").click();
  const report = panel.copied;
  assert.match(report, /^Outliers report for @first on Instagram/);
  getElementById("prompt-outliers-btn").click();
  assert.match(panel.copied, /Profile: @first on Instagram/);
  assert.ok(panel.copied.endsWith("## Videos\n" + report));
});

test("switching profiles invalidates results before page cleanup and rejects late updates", async () => {
  const { panel, getElementById, onMessage, cleanup } = startPanel("https://www.instagram.com/first/reels/");
  await panel.navigate("https://www.instagram.com/reel/ABC/");
  await panel.navigate("https://www.instagram.com/first/");
  assert.equal(panel.shareable(), panel.initialScan);

  const switching = panel.navigate("https://www.instagram.com/second/reels/");
  assert.equal(panel.shareable(), null);
  for (const id of ["export-btn", "share-outliers-btn", "copy-outliers-btn", "prompt-outliers-btn"]) {
    assert.equal(getElementById(id).disabled, true, id);
  }
  onMessage({ type: "outliers:state", state: panel.initialScan }, { tab: { id: 1 } });
  assert.equal(panel.shareable(), null);
  cleanup.resolve([]);
  await switching;
});
