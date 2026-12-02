import test from "node:test";
import assert from "node:assert/strict";
import { readFile, rm } from "node:fs/promises";
import { loadModule, tempDirPath } from "./load-module.mjs";

const load = () => loadModule("src/shared/email-link.ts");

test("reads the address from a mailto URL", async () => {
  const { emailFromMailto } = await load();
  assert.equal(emailFromMailto("mailto:rosty.build@gmail.com"), "rosty.build@gmail.com");
  assert.equal(emailFromMailto("MAILTO:a%2Bb@example.com?subject=Hi"), "a+b@example.com");
  assert.equal(emailFromMailto("https://example.com"), "");
});

test("the footer email link points at an address the click handler can read", async () => {
  const { emailFromMailto } = await load();
  const html = await readFile(new URL("../src/sidepanel.html", import.meta.url), "utf8");
  const href = html.match(/<a id="email-link"[^>]*href="([^"]+)"/)?.[1];
  assert.ok(href, "sidepanel.html has an <a id=\"email-link\" href=...>");
  assert.match(emailFromMailto(href), /^[^@\s]+@[^@\s]+$/);
});

test("feedback text shows the address whether or not the copy worked", async () => {
  const { emailFeedbackText } = await load();
  assert.equal(emailFeedbackText("rosty.build@gmail.com", true), "Email copied: rosty.build@gmail.com");
  assert.equal(emailFeedbackText("rosty.build@gmail.com", false), "Couldn't copy. Email: rosty.build@gmail.com");
});

test.after(async () => {
  await rm(tempDirPath, { recursive: true, force: true });
});
