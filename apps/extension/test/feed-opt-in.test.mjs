import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { setImmediate } from "node:timers/promises";
import { build } from "esbuild";

const bundle = await build({ entryPoints: ["src/feed-overlay.ts"], bundle: true, write: false });
const key = "outliers_feed_overlay";

// Exercise the bundled content script, including its initial asynchronous preference read.
function start(preference, storage = {}, missingViews = false) {
  let change;
  let nextTimerId = 2;
  const timeouts = new Map();
  const state = { bridges: 0, reads: 0, requests: [], now: Date.now(), interval: null };
  const document = new EventTarget();
  const events = new EventTarget();
  const location = { pathname: "/reels/Example/" };
  state.scroll = code => {
    location.pathname = "/reels/" + code + "/";
    events.dispatchEvent(new Event("scroll"));
  };
  state.mediaReads = [];
  state.counts = { views: missingViews ? null : 1250, followers: null };
  state.top = 0;
  const video = {
    isConnected: true,
    getBoundingClientRect: () => ({ left: 0, top: state.top, right: 400, bottom: state.top + 600, width: 400 }),
    closest: () => null,
    checkVisibility: () => true,
  };
  document.getElementsByTagName = () => { state.reads++; return [video]; };
  document.documentElement = { clientWidth: 900, appendChild(host) { host.isConnected = true; } };
  document.createElement = () => ({
    children: [], dataset: {}, style: {}, classList: { toggle() {} },
    set textContent(text) { this.firstChild = text ? { data: text } : null; },
    attachShadow: () => ({ append(_style, layer) { state.layer = layer; } }),
    append(...nodes) { this.children.push(...nodes); },
    appendChild(node) { this.append(node); },
    replaceChildren(...nodes) { this.children = nodes; },
    remove() { this.isConnected = false; },
    dispatchEvent(event) {
      const [code] = JSON.parse(event.detail);
      state.mediaReads.push(code);
      const username = code === "Example" ? "creator" : code.toLowerCase();
      const data = { [code]: { isVideo: true, pk: "12345", username, ...state.counts } };
      document.dispatchEvent(new CustomEvent("outliers:feed-response", { detail: JSON.stringify(data) }));
    },
  });
  runInNewContext(bundle.outputFiles[0].text, {
    document, AbortController, CustomEvent, Date: { now: () => state.now, parse: Date.parse },
    window: {
      location, innerWidth: 900, innerHeight: 800,
      addEventListener: events.addEventListener.bind(events), removeEventListener(type, fn, capture) { events.removeEventListener(type, fn, { capture }); },
      setInterval(fn) { state.interval = fn; return 1; },
      clearInterval() { state.interval = null; },
      setTimeout(fn) {
        const id = nextTimerId++;
        timeouts.set(id, fn);
        return id;
      },
      clearTimeout(id) { timeouts.delete(id); },
    },
    requestAnimationFrame(fn) { state.frame = () => { state.frame = null; fn(); }; return 1; },
    cancelAnimationFrame() { state.frame = null; },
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
          return k === key ? preference : storage;
        },
        async set(data) { Object.assign(storage, data); },
      },
    } },
  });
  state.runPendingTimeouts = async () => {
    for (const [id, fn] of [...timeouts]) {
      if (timeouts.delete(id)) fn();
    }
    await setImmediate();
  };
  state.backoff = value => change({ outliers_feed_backoff: { newValue: value } }, "local");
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
});

test("turning off wins over late startup and backoff reads", async () => {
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

test("the stats card reuses unchanged text on scroll and updates counts and verdict on refresh", async () => {
  const feed = start({ [key]: true });
  feed.counts = { followers: 10_000, views: 50_000 };
  feed.top = 120;
  await setImmediate();
  const card = () => feed.layer.children[0];
  const rows = () => card().children.map(row => row.children.map(span => span.firstChild));
  const labels = () => rows().map(row => row.map(node => node.data));
  assert.deepEqual(labels(), [["Followers", "10K"], ["Views", "50K"], ["5.0×", "OUTLIER"]]);
  const before = rows().flat();
  const position = card().style.transform;
  feed.top = 30;
  feed.scroll("Example");
  feed.frame();
  assert.notEqual(card().style.transform, position);
  const after = rows().flat();
  assert.equal(after.length, before.length);
  before.forEach((node, i) => assert.equal(after[i], node));

  feed.counts = { followers: 8_000, views: 16_000 };
  feed.interval();
  assert.deepEqual(labels(), [["Followers", "8K"], ["Views", "16K"], ["2.0×", "Not an outlier"]]);
  assert.equal(feed.layer.children.length, 1);
  assert.equal(feed.requests.length, 0);
});

test("scroll discovers the new Reel on the next frame without rereading unchanged posts", async () => {
  const feed = start({ [key]: true });
  await setImmediate();
  feed.scroll("Skipped");
  feed.scroll("Second");
  feed.frame();
  feed.scroll("Second");
  feed.frame();
  assert.deepEqual(feed.mediaReads, ["Example", "Second"]);
  assert.equal(feed.requests.length, 1);
  feed.requests[0].resolve({ ok: false, status: 404 });
  await setImmediate();
  feed.frame();
  feed.scroll("Latest");
  feed.frame();
  assert.equal(feed.requests.length, 1);
  feed.now += 1500;
  await feed.runPendingTimeouts();
  assert.equal(feed.requests.length, 2);
  assert.equal(feed.requests[1].url, "/latest/");
  feed.set(false);
  feed.scroll("Disabled");
  assert.equal(feed.frame, null);
});

test("a matching media response saves a profile round trip only for the right creator", async () => {
  for (const username of ["Creator", "another"]) {
    const feed = start({ [key]: true }, {}, true);
    await setImmediate();
    const item = { code: "Example", pk: "12345", play_count: 400, user: { username, follower_count: 50 } };
    feed.requests[0].resolve({ ok: true, json: async () => ({ items: [item] }) });
    await setImmediate();
    feed.frame();
    feed.now += 1500;
    feed.interval();
    assert.equal(feed.requests.length, username === "Creator" ? 1 : 2);
  }
});

test("a media 429 also pauses creator lookups across tabs and re-enabling", async () => {
  const saved = {};
  const feed = start({ [key]: true }, saved, true);
  await setImmediate();
  assert.match(feed.requests[0].url, /media\/12345\/info/);
  const now = feed.now;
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

test("oversized deadlines are bounded on 429, startup and storage events", async () => {
  const day = 86_400_000;
  for (const source of ["response", "startup", "event"]) {
    const saved = source === "startup" ? { outliers_feed_backoff: Date.now() + 365 * day } : {};
    const feed = start({ [key]: true }, saved);
    await setImmediate();
    if (source === "response") {
      feed.requests[0].resolve({ ok: false, status: 429, headers: new Headers({ "retry-after": "31536000" }) });
    } else if (source === "event") {
      feed.backoff(feed.now + 365 * day);
      feed.requests[0].resolve({ ok: false, status: 429, headers: new Headers({ "retry-after": "600" }) });
    }
    await setImmediate();
    assert.equal(saved.outliers_feed_backoff, feed.now + day);
    const count = source === "startup" ? 0 : 1;
    feed.now += day - 1;
    feed.interval();
    assert.equal(feed.requests.length, count);
    feed.now++;
    feed.interval();
    assert.equal(feed.requests.length, count + 1);
  }
});

test("creator lookups stay in tab memory and are discarded on switch-off", async () => {
  const saved = {};
  const feed = start({ [key]: true }, saved);
  await setImmediate();
  feed.requests[0].resolve({ ok: false, status: 404 });
  await setImmediate();
  feed.now += 3000;
  await feed.runPendingTimeouts();
  assert.equal(feed.requests[0].signal.aborted, false);
  feed.interval();
  assert.equal(feed.requests.length, 1);
  assert.deepEqual(saved, {});
  feed.set(false);
  feed.set(true);
  await setImmediate();
  assert.equal(feed.requests.length, 2);
  feed.requests[1].resolve({ ok: false, status: 404 });
  await setImmediate();
  await feed.runPendingTimeouts();
  assert.deepEqual(saved, {});
});

test("upgrading removes both old follower caches without touching consent, backoff or saved videos", async () => {
  const worker = await build({
    entryPoints: ["src/background.ts"], bundle: true, write: false, define: { __OUTLIERS_WATCH__: "false" },
  });
  const storage = {
    outliers_follower_cache: { creator: {} }, outliers_follower_cache_v2: { creator: {} },
    [key]: true, outliers_feed_backoff: 123, outliers_saved_reels: ["saved"],
  };
  let installed;
  const event = { addListener() {} };
  runInNewContext(worker.outputFiles[0].text, { chrome: {
    sidePanel: { async setPanelBehavior() {} }, action: { onClicked: event }, tabs: { onRemoved: event },
    runtime: { onInstalled: { addListener(fn) { installed = fn; } }, onMessage: event, onConnect: event },
    storage: { local: { async remove(keys) { for (const k of keys) delete storage[k]; } } },
  } });
  installed({ reason: "update" });
  await setImmediate();
  assert.deepEqual(storage, { [key]: true, outliers_feed_backoff: 123, outliers_saved_reels: ["saved"] });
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

test("stats stay beside their post and scroll past the top of the screen", async () => {
  const { statsPlacement } = await importFeedVideo();
  const bounds = { left: 380, width: 470, videoTop: 120, top: 120, bottom: 700 };
  const feed = statsPlacement(bounds, true, 1440);
  assert.equal(feed.left, 866);
  assert.equal(feed.top, 120);
  assert.equal(feed.compact, false);
  const reel = statsPlacement(bounds, false, 1440);
  assert.ok(reel.left >= 850 + 70);
  assert.equal(reel.top, 120);
  const scrolled = { ...bounds, videoTop: -180, top: 0, bottom: 400 };
  const past = statsPlacement(scrolled, true, 1440);
  assert.equal(past.top, -180);
  assert.equal(past.clipTop, 180);
  const compact = statsPlacement(scrolled, true, 900);
  assert.equal(compact.compact, true);
  assert.ok(compact.left + compact.width <= 850);
  assert.equal(compact.top, -180 + 58);
});

test("Home stats leave room for suggestions and footer links without narrowing Reels", async () => {
  const { statsPlacement } = await importFeedVideo();
  const bounds = { left: 406, width: 468, videoTop: 165, top: 165, bottom: 750 };
  const avatar = { left: 1039, top: 139, bottom: 183, width: 44, height: 44 };
  const footer = { left: 1035, top: 270, bottom: 288, width: 34, height: 18 };
  const card = statsPlacement(bounds, true, 1662, [avatar, footer]);
  assert.equal(card.left, 890);
  assert.equal(card.width, 133);
  assert.equal(card.compact, false);
  assert.equal(card.left + card.width, footer.left - 12);
  const moved = statsPlacement({ ...bounds, videoTop: 75, top: 75 }, true, 1662, [{ ...avatar, top: 49, bottom: 93 }]);
  assert.equal(moved.top, 75);
  assert.equal(moved.left + moved.width, avatar.left - 12);
  assert.equal(statsPlacement(bounds, true, 1662, [{ ...avatar, left: 990 }]).compact, true);
  assert.equal(statsPlacement(bounds, true, 1662, [{ ...avatar, top: 500, bottom: 544 }]).width, 184);
  assert.equal(statsPlacement(bounds, false, 1662, [avatar, footer]).width, 184);
});

test("a cropped portrait follows its media frame inside a scrolling feed", async () => {
  const { visibleVideo, statsPlacement } = await importFeedVideo({
    window: { innerWidth: 1400, innerHeight: 800 }, document: {},
    getComputedStyle: el => ({ overflowX: "visible", overflowY: el.overflow }),
  });
  const video = {
    checkVisibility: () => true,
    getBoundingClientRect: () => ({ top: -175, bottom: 625, height: 800, left: 200, right: 660 }),
    parentElement: {
      overflow: "hidden", scrollTop: 0,
      getBoundingClientRect: () => ({ top: -75, bottom: 525, height: 600 }),
      parentElement: {
        overflow: "auto", scrollTop: 200,
        getBoundingClientRect: () => ({ top: 20, bottom: 480, height: 460 }),
      },
    },
  };
  const layout = statsPlacement(visibleVideo(video), true, 1400);
  assert.equal(layout.top, -75);
  assert.equal(layout.clipTop, 95);
});
