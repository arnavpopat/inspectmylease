/**
 * lib/routes.ts — the route list, and the robots and sitemap files built
 * from it.
 *
 * Indexing rules this file enforces:
 *
 *   /r/{id} is a permanent, sessionless URL containing a real person's
 *   lease. It must never be indexed. That is asserted three ways: the page
 *   carries a noindex meta tag, the response carries an `X-Robots-Tag`
 *   header (which survives print and email flows, where the markup may be
 *   stripped), and robots.txt disallows the prefix.
 *
 *   The sitemap is generated from `INDEXABLE_ROUTES` and never written by
 *   hand. `sitemapXml` throws if any route sits under a no-index prefix, so
 *   a lease URL cannot reach it even if someone adds one to the list.
 *
 * Every absolute URL here comes from lib/origin.
 */

import { absoluteUrl, baseUrl } from "./origin";

/** A page crawlers may index. Adding one here adds it to the sitemap. */
export interface SiteRoute {
  path: string;
  changefreq?: "always" | "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "never";
  priority?: number;
}

/**
 * Every indexable route. Marketing and content pages belong here as they
 * are built; result pages never do.
 */
export const INDEXABLE_ROUTES: readonly SiteRoute[] = [
  { path: "/", changefreq: "weekly", priority: 1.0 },
  // A generated, masked sample report. It contains nobody's lease, which is
  // the whole reason it can be indexed while /r/ never can.
  { path: "/sample", changefreq: "monthly", priority: 0.6 },
  // What we store. Indexable on purpose: someone deciding whether to upload
  // a lease should be able to find it before they do.
  { path: "/privacy", changefreq: "monthly", priority: 0.4 },
];

/**
 * Prefixes that must never be indexed. `/r/` holds someone's lease
 * analysis; `/api/` is machine surface with no page behind it; `/account`
 * is one person's list of reports; `/auth/` is where sign-in links land,
 * and a crawler following one out of a leaked inbox would burn it.
 */
export const NOINDEX_PREFIXES: readonly string[] = ["/r/", "/api/", "/account", "/auth/"];

/** The value of the `X-Robots-Tag` header and of the page's robots meta tag. */
export const NOINDEX_DIRECTIVE = "noindex, nofollow";

export const isNoIndexPath = (path: string): boolean => NOINDEX_PREFIXES.some((p) => path === p.replace(/\/$/, "") || path.startsWith(p));

const xmlEscape = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The sitemap, generated from the route list.
 *
 * Throws rather than emitting a no-index URL. This is the assertion that
 * fails the build: `npm test` runs it, and the server calls it on startup,
 * so a bad route list cannot reach production silently.
 */
export function sitemapXml(routes: readonly SiteRoute[] = INDEXABLE_ROUTES): string {
  const offenders = routes.filter((r) => isNoIndexPath(r.path)).map((r) => r.path);
  if (offenders.length > 0) {
    throw new Error(
      `sitemap would expose no-index routes: ${offenders.join(", ")}. ` +
        `Result pages are sessionless URLs containing a person's lease and must never be indexed.`,
    );
  }
  const urls = routes
    .map((r) => {
      const parts = [`    <loc>${xmlEscape(absoluteUrl(r.path))}</loc>`];
      if (r.changefreq !== undefined) parts.push(`    <changefreq>${r.changefreq}</changefreq>`);
      if (r.priority !== undefined) parts.push(`    <priority>${r.priority.toFixed(1)}</priority>`);
      return `  <url>\n${parts.join("\n")}\n  </url>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

/** robots.txt, with the sitemap directive built from the configured origin. */
export function robotsTxt(): string {
  const disallow = NOINDEX_PREFIXES.map((p) => `Disallow: ${p}`).join("\n");
  return `User-agent: *\n${disallow}\nAllow: /\n\nSitemap: ${baseUrl()}/sitemap.xml\n`;
}

/** The head markup for an indexable page: one canonical tag, nothing else. */
export function canonicalTag(path: string): string {
  return `<link rel="canonical" href="${xmlEscape(absoluteUrl(path))}">`;
}

/** The head markup for a page that must never be indexed. */
export function noIndexTag(): string {
  return `<meta name="robots" content="${NOINDEX_DIRECTIVE}">`;
}
