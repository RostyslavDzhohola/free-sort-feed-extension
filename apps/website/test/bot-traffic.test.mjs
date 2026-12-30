import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.mjs";
import { DATAFAST } from "../site.config.mjs";

const { default: middleware, config } = await loadTs("../middleware.ts");

const CHATGPT = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot";
const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

/** Runs the middleware on one request; returns what it sent to DataFast and how many tasks it gave waitUntil. */
async function run(url, userAgent) {
  const sent = [];
  const pending = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (endpoint, init) => {
    sent.push({ endpoint: String(endpoint), body: JSON.parse(init.body) });
    return new Response('{"success":true}', { status: 200 });
  };
  try {
    const headers = { "user-agent": userAgent, "x-real-ip": "203.0.113.10" };
    const result = middleware(new Request(url, { headers }), { waitUntil: (p) => pending.push(p) });
    assert.equal(result.headers.get("x-middleware-next"), "1", "every request continues to the static site");
    await Promise.all(pending);
  } finally {
    globalThis.fetch = realFetch;
  }
  return { sent, scheduled: pending.length };
}

test("a crawler's page request on the production domain is reported to DataFast", { skip: !DATAFAST }, async () => {
  const { sent, scheduled } = await run(`https://${DATAFAST.domain}/privacy/`, CHATGPT);
  assert.equal(scheduled, 1, "the report runs in the background through waitUntil");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].endpoint, "https://datafa.st/api/ai-crawls");
  assert.equal(sent[0].body.websiteId, DATAFAST.websiteId);
  assert.equal(sent[0].body.href, `https://${DATAFAST.domain}/privacy/`);
  assert.equal(sent[0].body.ai.userAgent, CHATGPT);
  assert.equal(sent[0].body.ai.ip, "203.0.113.10");
});

test("robots.txt and the sitemap count as crawler requests", { skip: !DATAFAST }, async () => {
  for (const path of ["/robots.txt", "/sitemap-index.xml"]) {
    assert.equal((await run(`https://${DATAFAST.domain}${path}`, CHATGPT)).sent.length, 1, path);
  }
});

test("people, static files, previews and localhost send nothing", async () => {
  const domain = DATAFAST ? DATAFAST.domain : "outliers-extension.vercel.app";
  assert.equal((await run(`https://${domain}/`, CHROME)).sent.length, 0, "a person in Chrome");
  assert.equal((await run(`https://${domain}/og-image.png`, CHATGPT)).sent.length, 0, "an image");
  for (const host of ["outliers-extension-abc123-rostyslav-dzhoholas-projects.vercel.app", "localhost:4321"]) {
    const { sent, scheduled } = await run(`https://${host}/`, CHATGPT);
    assert.deepEqual([sent.length, scheduled], [0, 0], host);
  }
});

test("the matcher skips build assets and media but keeps pages and crawler files", () => {
  const [pattern] = config.matcher;
  const matches = (path) => new RegExp(`^${pattern}$`).test(path);
  for (const path of ["/", "/privacy/", "/robots.txt", "/sitemap-0.xml"]) assert.ok(matches(path), path);
  for (const path of ["/_astro/index.js", "/demo/x/thumbs/1.jpg", "/promo/outliers-1.1-promo.mp4", "/licenses/fraunces-OFL.txt"]) {
    assert.ok(!matches(path), path);
  }
});
