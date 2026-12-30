// Vercel Routing Middleware: DataFast bot traffic tracking.
// The site is static HTML, and AI assistants, search engines and training crawlers rarely run the browser
// script, so their requests are reported from here instead. @datafast/ai-crawl skips human traffic and static
// files locally and posts known crawlers' requests to DataFast in the background (waitUntil), so pages never
// wait on it. Like the browser script, it reports only on the production domain.
import { trackAICrawlerRequest } from "@datafast/ai-crawl";
import { next } from "@vercel/functions/middleware";
import { DATAFAST } from "./site.config.mjs";

export const config = {
  // Hashed build assets and media never need checking; robots.txt and the sitemaps still run through here.
  matcher: ["/((?!_astro/|demo/|promo/|licenses/).*)"],
};

interface RequestContext {
  waitUntil(promise: Promise<unknown>): void;
}

export default function middleware(request: Request, context: RequestContext): Response {
  if (DATAFAST && new URL(request.url).hostname === DATAFAST.domain) {
    trackAICrawlerRequest(request, context, { websiteId: DATAFAST.websiteId });
  }
  // Every request continues to the static site, on the Edge and Node.js middleware runtimes alike.
  return next();
}
