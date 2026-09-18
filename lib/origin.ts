/**
 * lib/origin.ts — the only place the site's own origin is decided.
 *
 * Every absolute link the product emits is built from here: Stripe's
 * success and cancel URLs, magic links, links inside emailed reports,
 * canonical tags, and the sitemap. No protocol or host literal belongs
 * anywhere else in the codebase, and a test enforces that.
 *
 * Resolution order:
 *   1. NEXT_PUBLIC_BASE_URL, a full origin such as https://inspectmylease.com
 *   2. VERCEL_URL, which Vercel sets per deployment and which carries no
 *      protocol, so a preview build resolves to itself
 *   3. the local development origin, for running the server by hand
 *
 * Framework-free on purpose. It reads only `process.env`, so it works in
 * the Node API today and moves into a Next app unchanged when there is one.
 */

/** Used when nothing is configured, and the value that ships in .env.example. */
export const DEV_BASE_URL = "http://localhost:3001";

/**
 * A placeholder origin used only to turn an incoming Node request into a
 * WHATWG `Request` so the router can read its path. It is never published,
 * never resolved, and never reaches a user. It lives here so that this file
 * remains the only one in the codebase containing a protocol literal.
 */
export const INTERNAL_REQUEST_ORIGIN = "http://internal";

const clean = (url: string): string => url.trim().replace(/\/+$/, "");

/**
 * The site's origin, with no trailing slash.
 *
 * Throws when a configured value is not a usable http(s) origin, because a
 * malformed origin silently produces broken payment redirects and dead
 * links in email, which are expensive to discover in production.
 */
export function baseUrl(): string {
  const configured = process.env["NEXT_PUBLIC_BASE_URL"];
  if (configured !== undefined && configured.trim() !== "") return validate(clean(configured), "NEXT_PUBLIC_BASE_URL");

  // Vercel sets this per deployment, without a protocol, so preview builds
  // link to themselves rather than to production.
  const vercel = process.env["VERCEL_URL"];
  if (vercel !== undefined && vercel.trim() !== "") {
    const host = clean(vercel).replace(/^https?:\/\//, "");
    return validate(`https://${host}`, "VERCEL_URL");
  }

  return DEV_BASE_URL;
}

/**
 * Whether the configured origin is served over TLS.
 *
 * Cookies read this to decide the `Secure` attribute: production is
 * https-only and must set it, a local http server cannot. It lives here
 * because the scheme is part of what this file decides, and because the
 * check would otherwise be a protocol literal in another file.
 */
export function isSecureOrigin(): boolean {
  return new URL(baseUrl()).protocol === "https:";
}

function validate(candidate: string, source: string): string {
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`${source} is not a valid URL: ${JSON.stringify(candidate)}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${source} must be http or https, got ${JSON.stringify(candidate)}`);
  }
  if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") {
    throw new Error(`${source} must be an origin with no path, got ${JSON.stringify(candidate)}`);
  }
  return clean(parsed.origin);
}

/**
 * An absolute URL for a path on this site. Callers pass a path and never
 * concatenate, so a missing or doubled slash cannot produce a dead link.
 */
export function absoluteUrl(path: string): string {
  return baseUrl() + (path.startsWith("/") ? path : `/${path}`);
}
