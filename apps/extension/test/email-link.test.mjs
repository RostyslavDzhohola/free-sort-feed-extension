import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../src/sidepanel.html", import.meta.url), "utf8");
const ts = await readFile(new URL("../src/sidepanel.ts", import.meta.url), "utf8");

test("the footer email link is a mailto: link to an address", () => {
  const href = html.match(/<a id="email-link"[^>]*href="([^"]+)"/)?.[1];
  assert.ok(href, "sidepanel.html has an <a id=\"email-link\" href=...>");
  assert.match(href, /^mailto:[^@\s?]+@[^@\s?]+(\?.*)?$/);
});

// Chrome drops mailto: clicks in a side panel, so sidepanel.ts opens the link in a new tab.
// Updating the active tab instead would replace the user's page when Gmail handles mailto:.
test("the email click opens a new tab and never navigates the active tab", () => {
  const fn = ts.match(/async function openMailto[\s\S]*?\n}\n/)?.[0];
  assert.ok(fn, "sidepanel.ts defines openMailto");
  assert.match(fn, /chrome\.tabs\.create\(/);
  assert.doesNotMatch(fn, /chrome\.tabs\.update\(/);
  assert.match(ts, /emailLink\.addEventListener\("click"[\s\S]*?preventDefault\(\)[\s\S]*?openMailto\(/);
});
