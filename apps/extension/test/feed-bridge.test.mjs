import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";

const bundle = await build({ entryPoints: ["src/feed-bridge.ts"], bundle: true, write: false });

test("visible posts use current Relay records without repeated full scans or a shared miss delay", () => {
  const records = new Map(Array.from({ length: 20_000 }, (_, i) => [String(i), {}]));
  const post = (code, play_count) => ({ __typename: "XDTMediaDict", code, media_type: 2, play_count });
  records.set("last", post("First", 42));
  let reads = 0;
  let scans = 0;
  const source = {
    get(id) { reads++; return records.get(id); },
    getRecordIDs() { scans++; return Array.from(records.keys()); },
  };
  const store = { getSource: () => source };
  const main = { __reactFiberTest: { memoizedProps: { relay: { getStore: () => store } } } };
  const document = new EventTarget();
  document.querySelector = () => main;
  class HTMLElement extends EventTarget { localName = "outliers-feed-overlay"; }
  const host = new HTMLElement();
  host.addEventListener("outliers:feed-request", event => {
    const request = new CustomEvent(event.type, { detail: event.detail });
    Object.defineProperty(request, "target", { value: host });
    document.dispatchEvent(request);
  });
  let response;
  document.addEventListener("outliers:feed-response", event => { response = JSON.parse(event.detail); });
  runInNewContext(bundle.outputFiles[0].text, { window: {}, document, HTMLElement, AbortController, CustomEvent });
  function read(code) {
    response = undefined;
    host.dispatchEvent(new CustomEvent("outliers:feed-request", { detail: JSON.stringify([code]) }));
    return response[code];
  }
  assert.equal(read("First").views, 42);
  assert.equal(reads, 1);
  for (let i = 0; i < 20; i++) {
    records.set("other" + i, {});
    records.set("last", post("First", 100 + i));
    assert.equal(read("First").views, 100 + i);
  }
  assert.equal(scans, 1);
  assert.equal(reads, 21);
  assert.equal(read("NoData"), undefined);
  assert.equal(read("NoData"), undefined);
  assert.equal(scans, 2);
  records.set("last", post("Second", 500));
  assert.equal(read("Second").views, 500);
  assert.equal(read("First"), undefined);
  assert.equal(scans, 4);
});
