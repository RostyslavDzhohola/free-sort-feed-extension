// Deploy-time settings for the website. Change them here or override them with env vars at build time:
//   SITE_URL=https://example.com SITE_INDEXABLE=false pnpm build:web
//
// SITE_URL feeds `site` in astro.config.mjs, which builds canonical URLs, Open Graph URLs, the sitemap and robots.txt.

/** Public origin of the site, without a trailing path. Production runs on Vercel's default domain. */
export const SITE_URL = process.env.SITE_URL ?? "https://outliers-extension.vercel.app";

/**
 * The owner approved launch, so pages are indexable. Set SITE_INDEXABLE=false for a build that must
 * stay out of search (every page then ships <meta name="robots" content="noindex, nofollow">).
 */
export const SITE_INDEXABLE = process.env.SITE_INDEXABLE !== "false";

/**
 * Demo profiles whose creator hasn't granted permission (permission: "pending" in
 * src/data/demo/profiles.json) always show in `astro dev`. Set this to true only for a local
 * preview build; production builds must leave it false.
 */
export const SHOW_PENDING_DEMO_PROFILES = process.env.SHOW_PENDING_DEMO_PROFILES === "true";

/**
 * DataFast analytics, cookieless script. Base.astro loads the tracker only when the page's hostname is
 * `domain`, so preview deployments and local builds send nothing. Set DATAFAST=false to build without it.
 */
export const DATAFAST = process.env.DATAFAST !== "false" && {
  websiteId: "dfid_RiEbjoAfKP438O6TBOWr0",
  domain: "outliers-extension.vercel.app",
};

/**
 * Outliers 1.1 (sort by likes, comments and every metric, Show: All, TikTok). On since 1.1.1 went live in
 * the Chrome Web Store on 2026-11-03. Set RELEASE_1_1=false for a build of the 1.0.8 copy.
 */
export const RELEASE_1_1 = process.env.RELEASE_1_1 !== "false";

/**
 * Outliers 1.3: the Prompt button (a ready-made AI agent prompt with the list inside) on the features list, the hero and the
 * demo panel. Live since 1.3.1. Disable it for a build without Prompt.
 */
export const RELEASE_1_3 = RELEASE_1_1 && process.env.RELEASE_1_3 !== "false";

// The screenshot reporter landed after v1.3.1. Keep its support and policy changes together.
export const BUG_REPORTS = process.env.BUG_REPORTS === "true";

/**
 * The 1.1 promo video in public/promo/. It ships, and shows at the top of Features, only with RELEASE_1_1:
 * integrations/prune-promo.mjs removes public/promo/ from dist/ otherwise, so it can't be fetched by URL.
 */
export const PROMO_VIDEO = {
  src: "/promo/outliers-1.1-promo.mp4",
  poster: "/promo/outliers-1.1-promo-poster.jpg",
  width: 1920,
  height: 1080,
};
