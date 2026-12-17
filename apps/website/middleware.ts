// Vercel Routing Middleware: DataFast bot traffic tracking.
// The site is static HTML, and AI assistants, search engines and training crawlers rarely run the browser
// script, so their requests are reported from here instead. @datafast/ai-crawl skips human traffic and static
// files locally and posts known crawlers' requests to DataFast in the background (waitUntil), so pages never
// wait on it. Like the browser script, it reports only on the production domain.
import { trackAICrawlerRequest } from "@datafast/ai-crawl";
import { DATAFAST } from "./site.config.mjs";

export const config = {
  // Hashed build assets and media never need checking; robots.txt and the sitemaps still run through here.
  matcher: ["/((?!_astro/|demo/|promo/|licenses/).*)"],
};

interface RequestContext {
  waitUntil(promise: Promise<unknown>): void;
}

export default function middleware(request: Request, context: RequestContext): void {
  if (!DATAFAST || new URL(request.url).hostname !== DATAFAST.domain) return;
  trackAICrawlerRequest(request, context, { websiteId: DATAFAST.websiteId });
}
