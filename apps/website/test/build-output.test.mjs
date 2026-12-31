// Checks the static build in dist/ (the `test` script builds first) against DESIGN-SPEC §2, §8 and §9.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { BUG_REPORTS, DATAFAST, RELEASE_1_1, RELEASE_1_3, SITE_INDEXABLE, SITE_URL } from "../site.config.mjs";

const dist = new URL("../dist/", import.meta.url);
const read = (path) => readFileSync(new URL(path, dist), "utf8");
const pages = {
  "/": "index.html",
  "/privacy/": "privacy/index.html",
  "/support/": "support/index.html",
  "/404": "404.html",
};
const html = Object.fromEntries(Object.entries(pages).map(([route, file]) => [route, read(file)]));
const STORE_URL = "https://chromewebstore.google.com/detail/outliers/heogkfpbeagpoodininnfhdgjmpdalgj";

test("every route and SEO file is emitted", () => {
  for (const file of [...Object.values(pages), "robots.txt", "sitemap-index.xml", "og-image.png", "favicon.png"]) {
    assert.ok(existsSync(new URL(file, dist)), `missing dist/${file}`);
  }
  assert.match(read("robots.txt"), new RegExp(`Sitemap: ${SITE_URL}/sitemap-index.xml`));
  const sitemap = read("sitemap-0.xml");
  for (const route of ["/", "/privacy/", "/support/"]) assert.ok(sitemap.includes(`<loc>${SITE_URL}${route}</loc>`), route);
  assert.ok(!sitemap.includes("404"));
});

test("pages follow the launch switch and canonicals come from the site URL", () => {
  for (const [route, page] of Object.entries(html)) {
    const indexable = SITE_INDEXABLE && route !== "/404";
    const robots = indexable ? "index, follow" : "noindex, nofollow";
    assert.ok(page.includes(`<meta name="robots" content="${robots}">`), `${route} must be ${robots}`);
    if (route === "/404") {
      assert.ok(!page.includes('rel="canonical"'), "404 has no canonical");
    } else {
      assert.ok(page.includes(`<link rel="canonical" href="${SITE_URL}${route}">`), `${route} canonical`);
      assert.ok(page.includes(`<meta property="og:image" content="${SITE_URL}/og-image.png">`), `${route} og:image`);
    }
  }
});

test("each page has exactly one h1 and a skip link to main", () => {
  for (const [route, page] of Object.entries(html)) {
    assert.equal(page.match(/<h1[\s>]/g)?.length, 1, `${route} h1 count`);
    assert.ok(page.includes('href="#main"') && page.includes('id="main"'), `${route} skip link`);
  }
});

/** Runs the inline DataFast loader as a browser would on `hostname`; returns the queue and any script it added. */
function runDataFastLoader(page, hostname) {
  const tag = page.match(/<script id="datafast-queue"([^>]*)>([\s\S]*?)<\/script>/);
  assert.ok(tag, "the DataFast queue script is present");
  const dataset = {
    websiteId: tag[1].match(/data-website-id="([^"]+)"/)?.[1],
    domain: tag[1].match(/data-domain="([^"]+)"/)?.[1],
  };
  const added = [];
  const window = {};
  const document = {
    currentScript: { dataset },
    createElement: () => ({ dataset: {} }),
    head: { appendChild: (el) => added.push(el) },
  };
  runInNewContext(tag[2], { window, document, location: { hostname } });
  return { window, added, dataset };
}

test("DataFast loads only on the production domain, with goals queued until it does; no other third-party scripts", () => {
  for (const [route, page] of Object.entries(html)) {
    for (const [, src] of page.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)) {
      assert.ok(src.startsWith("/_astro/"), `${route} has no static third-party script: ${src}`);
    }
    if (!DATAFAST) {
      assert.ok(!page.includes("datafa.st"), `${route} has no DataFast code`);
      continue;
    }
    const live = runDataFastLoader(page, DATAFAST.domain);
    assert.deepEqual(live.dataset, { websiteId: DATAFAST.websiteId, domain: DATAFAST.domain });
    assert.equal(live.added.length, 1, `${route} loads the tracker on ${DATAFAST.domain}`);
    assert.equal(live.added[0].src, "https://datafa.st/js/script.cookieless.js", "the cookieless tracker");
    assert.deepEqual({ ...live.added[0].dataset }, { websiteId: DATAFAST.websiteId, domain: DATAFAST.domain });
    live.window.datafast("install_click", { location: "hero" });
    assert.deepEqual(Array.from(live.window.datafast.q[0]), ["install_click", { location: "hero" }], "early goals are buffered");
    for (const host of ["outliers-extension-abc123-rostyslav-dzhoholas-projects.vercel.app", "localhost", "127.0.0.1"]) {
      const other = runDataFastLoader(page, host);
      assert.equal(other.added.length, 0, `${route} sends nothing from ${host}`);
      assert.equal(typeof other.window.datafast, "function", `goals still queue harmlessly on ${host}`);
    }
  }
});

test("JS stays under the 60 KB budget", () => {
  const assets = new URL("_astro/", dist);
  const external = readdirSync(assets).filter((f) => f.endsWith(".js")).reduce((sum, f) => sum + statSync(new URL(f, assets)).size, 0);
  const inline = [...html["/"].matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].reduce((sum, m) => sum + m[1].length, 0);
  assert.ok(external + inline < 60_000, `JS is ${external + inline} bytes`);
});

test("store links open in a new tab without referrer and count as install_click goals", () => {
  const links = [...html["/"].matchAll(/<a[^>]+href="([^"]+)"[^>]*>/g)].filter(([, href]) => href === STORE_URL);
  assert.equal(links.length, 2, "masthead and hero");
  for (const [tag] of links) assert.ok(tag.includes('target="_blank"') && tag.includes('rel="noopener noreferrer"'), tag);
  for (const [tag] of links) assert.ok(tag.includes('data-fast-goal="install_click"'), tag);
  assert.deepEqual(
    links.map(([tag]) => tag.match(/data-fast-goal-location="([^"]+)"/)?.[1]),
    ["nav", "hero"],
  );
});

test("home page copy follows the spec", () => {
  const home = html["/"];
  assert.ok(!/Prototype C|All prototypes/.test(home), "prototype-only bar must not ship");
  assert.ok(home.includes("Some Reels travel far past a creator's own audience. Outliers helps you spot them."), "revised hero lede");
  assert.ok(home.includes('<span class="mark">at least five views per follower</span>'), "marked phrase");
  assert.equal(home.match(/<details>/g)?.length, RELEASE_1_3 ? 10 : RELEASE_1_1 ? 9 : 8, "FAQ includes the live features");
  assert.ok(home.includes("Is it really free? Which browsers?"), "the FAQ opens with free");
  assert.ok(home.includes(RELEASE_1_1 ? "It scanned fewer Reels than my scan limit." : "I set a small scan limit, but it scanned more."), "scan-limit FAQ (1.1 stops at exactly the limit)");
  assert.ok(/real snapshot of @[\w.]+, captured|sample data from a fictional profile/.test(home), "hero compare names its data source");
  assert.ok(
    /Replay of a real snapshot captured .+, checked against the extension&#39;s own export\. Live numbers on Instagram will differ\.|Sample data from a fictional profile, @sample\.studio\./.test(home),
    "demo honesty label",
  );
  assert.ok(!/real scan/i.test(home), "snapshots aren't called scans: the verifying export can come from another session");
  assert.ok(home.includes('href="/privacy/"'), "privacy policy link");
  assert.ok(!/testimonial|trusted by|★/i.test(home), "no social proof without owner approval");
});

test("launch layout: nav, section order, FAQ naming", () => {
  const home = html["/"];
  const nav = home.match(/<nav class="mast-links"[^>]*>([\s\S]*?)<\/nav>/)[1];
  assert.deepEqual([...nav.matchAll(/<a href="#([^"]+)">([^<]+)<\/a>/g)].map((m) => `${m[1]}:${m[2]}`), ["demo:Demo", "features:Features", "setup:Setup", "faq:FAQ"]);
  const order = ["top", "demo", "features", "setup", "privacy", "faq"].map((id) => home.indexOf(`id="${id}"`));
  assert.ok(order.every((pos) => pos > 0), "every section is present");
  assert.deepEqual([...order].sort((a, b) => a - b), order, "Hero → Demo → Features → Setup → Privacy → FAQ");
  assert.ok(!home.includes('id="bar"') && !home.includes('id="uses"'), "Setting the bar and Ways to use it are folded into Features");
  assert.ok(!home.includes('id="tour"'), "the annotated-panel chapter is replaced by the demo");
  assert.ok(home.includes('<p class="smallcaps">FAQ</p>'));
  assert.ok(!/>Questions</.test(home));
  for (const page of Object.values(html)) assert.ok(!/href="\/?#(privacy|tour)"/.test(page), "Privacy and The panel are not in the nav");
});

test("revision 2: it reads as completely free, without promising forever", () => {
  const home = html["/"];
  assert.ok(home.includes("100% free · no account · no paywall"));
  assert.ok(home.includes("<dd>Completely free</dd>"));
  assert.ok(!home.includes("Start your"), "no closing CTA: the masthead and hero carry the store button");
  for (const page of Object.values(html)) assert.ok(!/free forever|forever free/i.test(page));
});

test("revision 2: demo replays snapshots through the panel hooks", () => {
  const home = html["/"];
  for (const hook of ["data-panel-run", "data-panel-stop", "data-panel-reset", "data-panel-limit", "data-panel-mode", "data-panel-sort-key", "data-panel-sort-dir", "data-panel-list", "data-panel-csv", "data-panel-copy"]) {
    assert.ok(home.includes(hook), hook);
  }
  assert.match(home, /data-zone="4">\s*<p[^>]*data-panel-summary/);
  assert.ok(home.includes("data-demo-grid-summary"));
  for (const hook of ["min-likes", "min-comments", "clear-engagement", "summary", "limit-label"]) {
    assert.ok(home.includes("data-panel-" + hook), hook);
  }
  for (const mode of ["ratio5x", "minViews", "all"]) assert.ok(home.includes(`data-panel-mode="${mode}"`), `Show: ${mode}`);
  const sortOptions = [...home.match(/<select[^>]*data-panel-sort-key[^>]*>([\s\S]*?)<\/select>/)[1].matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(sortOptions, ["views", "multiple"], "the replica sorts only by what a snapshot holds");
  for (const zone of [1, 2, 3, 4, 5]) assert.ok(home.includes(`data-zone="${zone}"`) && home.includes(`id="demo-hint-${zone}"`), `hint ${zone}`);
  const json = home.match(/<script type="application\/json" data-demo-data>([\s\S]*?)<\/script>/)[1];
  const { profiles } = JSON.parse(json);
  assert.ok(profiles.length >= 1);
  for (const p of profiles) assert.equal(p.reels.length > 0, true, p.handle);
});

test("the owner's real profile ships in the production demo, with no third-party credit", () => {
  if (process.env.SHOW_PENDING_DEMO_PROFILES === "true") return;
  const home = html["/"];
  const { profiles } = JSON.parse(home.match(/<script type="application\/json" data-demo-data>([\s\S]*?)<\/script>/)[1]);
  const owner = profiles.find((p) => p.handle === "heyrostyslav");
  assert.ok(owner, "@heyrostyslav is in the demo");
  assert.ok(owner.reels.some(r => r.estimated?.includes("views")), "abbreviated view counts carry through to the replay");
  for (const reel of owner.reels) assert.equal(Boolean(reel.estimated?.includes("views")), /[KMB]$/i.test(reel.viewsText));
  assert.equal(owner.kind, "real");
  assert.equal(owner.owner, true);
  assert.equal(profiles[0].handle, "heyrostyslav", "with pending creators left out, the owner's profile opens the demo");
  assert.ok(/<p class="demo-credit" data-demo-credit hidden[\s>]/.test(home), "no creator credit for the owner's own profile");
  assert.ok(home.includes("Replay of a real snapshot captured"), "real-snapshot honesty label");
});

test("the creator credit keeps spaces between its lead, link and detail", () => {
  const credit = html["/"].match(/<p class="demo-credit"[\s\S]*?<\/p>/)[0];
  assert.match(credit, /<\/span> <a data-demo-credit-link/, "space after the lead");
  assert.match(credit, /<\/a>\. <span data-demo-credit-detail/, "space after the link");
});

test("every page carries the disclaimer, page links and footer icon links", () => {
  const icons = [
    "mailto:rosty.build@gmail.com",
    "https://www.instagram.com/heyrostyslav/",
    "https://x.com/dzhohola",
    "https://github.com/RostyslavDzhohola",
    "https://www.youtube.com/@RostyslavDzhohola",
    "https://www.linkedin.com/in/rostyslav-dzhohola/",
    "https://rostyslav.dev",
    "https://www.tiktok.com/@rostyslavdzhohola",
  ];
  for (const [route, page] of Object.entries(html)) {
    assert.ok(page.includes("Not affiliated with, endorsed by, or sponsored by Instagram or Meta."), `${route} disclaimer`);
    assert.ok(page.includes('is made by <a href="https://rostyslav.dev" target="_blank" rel="noopener noreferrer">Rosty</a>.'), `${route} credit`);
    assert.ok(page.includes(`href="https://github.com/RostyslavDzhohola/free-sort-feed-extension"`), `${route} source code link`);
    for (const href of ["/privacy/", "/support/"]) assert.ok(page.includes(`href="${href}"`), `${route} → ${href}`);
    const footer = page.slice(page.indexOf('<footer class="footer">'));
    const footerIcons = footer.slice(footer.indexOf('<ul class="footer-icons"'));
    for (const href of icons) {
      const tag = footerIcons.match(new RegExp(`<a href="${href.replace(/[.?*+^$()|[\]\\]/g, "\\$&")}"[^>]*>`))?.[0];
      assert.ok(tag, `${route} footer → ${href}`);
      assert.ok(/aria-label="[^"]+"/.test(tag) && /title="[^"]+"/.test(tag), `${href} has a label and tooltip`);
      if (!href.startsWith("mailto:")) assert.ok(tag.includes('target="_blank"') && tag.includes('rel="noopener noreferrer"'), href);
    }
    assert.equal(footer.match(/tiktok\.com/gi)?.length, 1, `${route} links TikTok exactly once`);
  }
});

test("demo profiles without permission never reach a production build", () => {
  if (process.env.SHOW_PENDING_DEMO_PROFILES === "true") return;
  const entries = JSON.parse(readFileSync(new URL("../src/data/demo/profiles.json", import.meta.url), "utf8"));
  const files = [];
  const walk = (url) => {
    for (const name of readdirSync(url)) {
      const child = new URL(name, url);
      if (statSync(child).isDirectory()) walk(new URL(name + "/", url));
      else files.push(child);
    }
  };
  walk(dist);
  for (const { handle } of entries.filter((e) => e.permission !== "granted")) {
    assert.ok(!files.some((f) => f.pathname.includes(`/demo/${handle}/`)), `no assets for @${handle}`);
    for (const f of files.filter((f) => /\.(html|js|css|xml|txt|json)$/.test(f.pathname))) {
      assert.ok(!readFileSync(f, "utf8").includes(handle), `${f.pathname} mentions @${handle}`);
    }
  }
});

test("1.1 copy and the promo video stay off until 1.1 is in the store, behind one flag", () => {
  const home = html["/"];
  const promo = new URL("promo/", dist);
  if (RELEASE_1_1) {
    assert.ok(home.includes("Sort by any metric") && home.includes("TikTok, too") && home.includes("Change it, no rescan"), "1.1 features show");
    assert.ok(!home.includes('class="features-soon"'));
    assert.ok(home.includes("Does it work on TikTok?"), "TikTok FAQ");
    const video = home.match(/<video[^>]*>/)?.[0];
    assert.ok(video, "promo video on the page");
    for (const file of ["outliers-1.1-promo.mp4", "outliers-1.1-promo-poster.jpg"]) {
      assert.ok(video.includes(`/promo/${file}`), `video uses ${file}`);
      assert.ok(existsSync(new URL(file, promo)), `dist/promo/${file} ships`);
    }
    assert.ok(/\spreload="none"/.test(video) && /\scontrols[\s>=]/.test(video), "the video loads on demand, with controls");
    return;
  }
  assert.ok(/<span class="smallcaps">Coming soon<\/span> TikTok support, and sorting by likes and comments\./.test(home), "labelled coming-soon line");
  // /privacy/ is the store listing's policy, so it covers 1.1 already (checked below).
  for (const [route, page] of Object.entries(html)) {
    if (route === "/privacy/") continue;
    assert.ok(!/new in 1\.1|Sort by any metric|Change it, no rescan|Instagram and TikTok|tiktok\.com\/@handle|<video/.test(page), "no 1.1 promises");
    assert.ok(!page.includes("/promo/"), "no link to the unreleased video");
  }
  assert.ok(!existsSync(promo), "the unreleased promo video isn't in dist/");
  assert.ok(home.includes("Sorting by likes and comments is coming soon"), "FAQ says not yet");
});

test("the site is honest about its own analytics, and keeps the extension's claims separate", () => {
  const privacy = html["/privacy/"];
  assert.ok(!/This site has no analytics/.test(privacy), "the old no-analytics claim is gone");
  if (DATAFAST) {
    assert.ok(privacy.includes("DataFast") && privacy.includes("cookieless mode"), "privacy names DataFast and cookieless mode");
    assert.ok(privacy.includes("The extension sends nothing to DataFast, and nothing to the developer."));
  }
  assert.ok(privacy.includes("sets no cookies and has no analytics, tracking or ads"), "the extension's own claims stay");
  assert.ok(privacy.includes(BUG_REPORTS ? "Effective December 30, 2026 (revision 3)" : "Effective December 30, 2026 (revision 2)"), "distinguish the bug reporting update from earlier policies on the same day");
  assert.equal(privacy.includes("one screenshot without audio and stops sharing"), BUG_REPORTS);
  assert.equal(html["/support/"].includes("Copy &amp; open draft"), BUG_REPORTS);
  assert.ok(privacy.includes("versions 1.0.8 through 1.3.1"), "policy covers the live and the reviewed version");
  for (const disclosure of ["off by default", "existing Instagram session", "video ID", "same video and creator", "without another request", "creator handle", "keeps only your on/off choice", "turning stats off clears these lookups", "24 hours", "If a follower count is unavailable", "one hour", "Video view lookups", "never contacts an AI service"]) {
    assert.ok(privacy.includes(disclosure), `privacy discloses ${disclosure} even before the marketing switch`);
  }
  assert.ok(privacy.includes("<code>tiktok.com</code>") && privacy.includes("Turn on TikTok"), "privacy lists the optional TikTok access");
  assert.ok(!privacy.includes("/promo/"), "no link to the unreleased video");
  assert.ok(html["/"].includes("it counts visits and button clicks with cookieless analytics"), "privacy band separates site and extension");
});

test("the Prompt button shows only once 1.3 is in the store, behind one flag", () => {
  const home = html["/"];
  if (RELEASE_1_3) {
    for (const page of [home, html["/support/"]]) {
      for (const text of ["Stats on Instagram videos", "Minimum likes and comments still apply", "safety limit", "loading stalls"]) {
        assert.ok(page.includes(text), text);
      }
    }
    assert.ok(home.includes('class="features-ai"') && home.includes("Hand it to your AI agent."), "Prompt feature");
    assert.ok(home.includes("hand the list to your AI agent"), "hero line");
    assert.match(home, /<button[^>]*data-panel-copy[^>]*>Copy<\/button>/, "demo panel keeps Copy");
    assert.match(home, /<button[^>]*data-panel-prompt[^>]*>Prompt<\/button>/, "demo panel Prompt button");
    assert.ok(home.includes("Pick the single best video and explain why it beat the rest."), "the sample prompt comes from the extension's wording");
    return;
  }
  for (const page of Object.values(html)) {
    assert.ok(!/data-panel-prompt|AI agent|features-ai/.test(page), "no 1.3 promises");
  }
  // The demo's script too: the off flag drops the brief and its status line from the bundle.
  const scripts = [];
  const walk = (url) => {
    for (const name of readdirSync(url)) {
      const child = new URL(name, url);
      if (statSync(child).isDirectory()) walk(new URL(name + "/", url));
      else if (name.endsWith(".js")) scripts.push(child);
    }
  };
  walk(dist);
  assert.ok(scripts.length > 0, "the build has client scripts");
  for (const file of scripts) {
    assert.ok(!/AI agent|video strategist/.test(readFileSync(file, "utf8")), `${file.pathname} has no 1.3 wording`);
  }
});
