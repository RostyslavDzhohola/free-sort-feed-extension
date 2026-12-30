import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { setImmediate } from "node:timers/promises";
import { build } from "esbuild";

const bundle = await build({ entryPoints: ["src/feed-overlay.ts"], bundle: true, write: false });
const key = "outliers_feed_overlay";

// Exercise the bundled content script, including its initial asynchronous preference read.
function start(preference, cache = {}, missingViews = false) {
  let change;
  const state = { bridges: 0, reads: 0, requests: [], saves: [], interval: null };
  const document = new EventTarget();
  const video = {
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 400, bottom: 600, width: 400 }),
    closest: () => null,
    checkVisibility: () => true,
  };
  document.querySelectorAll = () => { state.reads++; return [video]; };
  document.documentElement = { appendChild() {} };
  document.createElement = () => ({
    attachShadow: () => ({ append() {} }),
    remove() {},
    dispatchEvent() {
      const data = { Example: { isVideo: true, pk: "12345", views: missingViews ? null : 1250, username: "creator", followers: null } };
      document.dispatchEvent(new CustomEvent("outliers:feed-response", { detail: JSON.stringify(data) }));
    },
  });
  runInNewContext(bundle.outputFiles[0].text, {
    document, AbortController, CustomEvent,
    window: {
      location: { pathname: "/reels/Example/" }, innerWidth: 600, innerHeight: 800,
      addEventListener() {}, removeEventListener() {},
      setInterval(fn) { state.interval = fn; return 1; },
      clearInterval() { state.interval = null; },
      setTimeout(fn, delay) { if (delay === 2000) state.saves.push(fn); return 2; },
      clearTimeout() {},
    },
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    fetch(url, options) {
      const pending = Promise.withResolvers();
      state.requests.push({ ...pending, signal: options.signal, url });
      return pending.promise;
    },
    chrome: { runtime: { async sendMessage() { state.bridges++; return true; } }, storage: {
      onChanged: { addListener(fn) { change = fn; } },
      local: {
        async get(k) {
          if (preference === null) throw new Error("unavailable");
          return k === key ? preference : cache;
        },
        async set(data) { Object.assign(cache, data); },
      },
    } },
  });
  state.set = value => change({ [key]: { newValue: value } }, "local");
  return state;
}

test("feed access requires an explicit true, including after storage errors or removal", async () => {
  for (const preference of [{}, { [key]: false }, { [key]: "true" }, null]) {
    const state = start(preference);
    await setImmediate();
    assert.equal(state.interval, null);
    assert.equal(state.bridges, 0);
    assert.equal(state.reads, 0);
    assert.equal(state.requests.length, 0);
  }
  const state = start({ [key]: true });
  await setImmediate();
  assert.equal(state.reads, 1);
  assert.equal(state.requests.length, 1);
  const sweep = state.interval;
  state.set(undefined);
  assert.equal(state.interval, null);
  assert.equal(state.requests[0].signal.aborted, true);
  state.requests[0].resolve({ ok: true, json: async () => ({ data: { user: { follower_count: 50 } } }) });
  await setImmediate();
  sweep();
  assert.equal(state.reads, 1);
  assert.equal(state.requests.length, 1);
  assert.deepEqual(state.saves, []);
});

test("turning off wins over late startup and cache reads", async () => {
  for (const waitForPreference of [true, false]) {
    const pending = Promise.withResolvers();
    const state = waitForPreference ? start(pending.promise) : start({ [key]: true }, pending.promise);
    await setImmediate();
    state.set(false);
    pending.resolve({ [key]: true });
    await setImmediate();
    assert.equal(state.bridges, 0);
    assert.equal(state.reads, 0);
    assert.equal(state.requests.length, 0);
    assert.equal(state.interval, null);
    state.set(true);
    await setImmediate();
    assert.equal(state.requests.length, 1);
    state.set(false);
    assert.equal(state.requests[0].signal.aborted, true);
  }
});

test("a media 429 also pauses creator lookups across tabs and re-enabling", async () => {
  const saved = {};
  const feed = start({ [key]: true }, saved, true);
  await setImmediate();
  assert.match(feed.requests[0].url, /media\/12345\/info/);
  const now = Date.now();
  feed.requests[0].resolve({ ok: false, status: 429, headers: new Headers({ "retry-after": "1200" }) });
  await setImmediate();
  assert.ok(saved.outliers_feed_backoff >= now + 1200000);
  feed.set(false);
  feed.set(true);
  const other = start({ [key]: true }, saved);
  await setImmediate();
  feed.interval();
  other.interval();
  assert.equal(feed.requests.length, 1);
  assert.equal(other.requests.length, 0);
});

test("a linked Reel waits for a conflicting URL and works on the plain Reels route", async () => {
  const { videoIdentity } = await importFeedVideo();
  const video = { closest: selector => selector === "a[href]" ? { getAttribute: () => "/reel/CodeB/" } : null };
  assert.equal(videoIdentity(video, "CodeA", video), null);
  assert.equal(videoIdentity(video, null, video)?.code, "CodeB");
  assert.equal(videoIdentity(video, "CodeB", null), null);
});

async function importFeedVideo(globals = {}) {
  const bundle = await build({ entryPoints: ["src/shared/feed-video.ts"], format: "cjs", bundle: true, write: false });
  const module = { exports: {} };
  runInNewContext(bundle.outputFiles[0].text, { module, ...globals });
  return module.exports;
}

test("visibility and clipping filter videos before requests and placement", async () => {
  const { visibleVideo } = await importFeedVideo({
    window: { innerWidth: 700, innerHeight: 700 }, document: {}, getComputedStyle: () => ({ overflowX: "visible", overflowY: "hidden" }),
  });
  const video = {
    getBoundingClientRect: () => ({ top: -70, bottom: 580, left: 40, right: 440 }),
    checkVisibility: () => false,
  };
  assert.equal(visibleVideo(video), null);
  video.checkVisibility = () => true;
  assert.equal(visibleVideo(video).top, 0);
  video.parentElement = { getBoundingClientRect: () => ({ top: 600, bottom: 640 }) };
  assert.equal(visibleVideo(video), null);
});
