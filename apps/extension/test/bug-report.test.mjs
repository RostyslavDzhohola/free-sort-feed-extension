import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const { captureScreenshot, bugReportUrl } = await loadModule("src/bug-report.ts");

test("a bug description stays in the email body, even with URL parameters and newlines", () => {
  const description = "Views & likes? #2 + 📸\n&bcc=someone@example.org";
  const draft = new URL(bugReportUrl("support@example.org", description, "1.3.0"));
  assert.equal(draft.protocol, "mailto:");
  assert.equal(draft.pathname, "support@example.org");
  assert.deepEqual([...draft.searchParams], [
    ["subject", "Outliers bug report"],
    ["body", description.replace("\n", "\r\n") + "\r\n\r\nOutliers 1.3.0"],
  ]);
});

test("screen sharing stops after one frame, including when capture fails", async t => {
  const track = { stop: t.mock.fn() };
  const frame = {};
  const grabFrame = t.mock.fn(async () => frame);
  const devices = {
    async getDisplayMedia(options) {
      assert.equal(options.audio, false);
      return { getVideoTracks: () => [track], getTracks: () => [track] };
    },
  };
  Object.defineProperty(navigator, "mediaDevices", { value: devices, configurable: true });
  globalThis.ImageCapture = class {
    constructor(source) { assert.equal(source, track); }
    grabFrame = grabFrame;
  };
  t.after(() => {
    delete navigator.mediaDevices;
    delete globalThis.ImageCapture;
  });

  assert.equal(await captureScreenshot(), frame);
  assert.equal(grabFrame.mock.callCount(), 1);
  assert.equal(track.stop.mock.callCount(), 1);
  grabFrame.mock.mockImplementation(async () => { throw new Error("capture failed"); });
  await assert.rejects(captureScreenshot(), /capture failed/);
  assert.equal(track.stop.mock.callCount(), 2);
});
