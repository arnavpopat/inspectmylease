/**
 * Result pages hold a real person's lease at a permanent, sessionless URL.
 * They must never be indexable, and the sitemap must never name one.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { createMockClassifier , type AnalysisResult } from "@inspectmylease/engine";
import { INDEXABLE_ROUTES, NOINDEX_DIRECTIVE, isNoIndexPath, robotsTxt, sitemapXml } from "../../lib/routes";
import { createApp, type AnalyzeEnvelope } from "../src/app";

/** These suites view as a paid tier, so the analysis is always the full shape. */
type PaidEnvelope = AnalyzeEnvelope & { analysis: AnalysisResult };
import { MemoryStore } from "../src/store";

const HTML = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
const BASE = "http://test.local";
const ORIGIN = "https://inspectmylease.com";

const saved = process.env["NEXT_PUBLIC_BASE_URL"];
process.env["NEXT_PUBLIC_BASE_URL"] = ORIGIN;
afterEach(() => {
  if (saved === undefined) delete process.env["NEXT_PUBLIC_BASE_URL"];
  else process.env["NEXT_PUBLIC_BASE_URL"] = saved;
  process.env["NEXT_PUBLIC_BASE_URL"] = ORIGIN;
});

function app() {
  const store = new MemoryStore();
  return { app: createApp({ store, classifier: createMockClassifier(), html: HTML }), store };
}
const analyze = (a: ReturnType<typeof createApp>) =>
  a.fetch(
    new Request(`${BASE}/api/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "7. ENTRY. Landlord may enter the premises at any time without notice.", context: {} }),
    }),
    { ip: "4.4.4.4" },
  );

describe("what we store is a page anyone can find before uploading", () => {
  const app = createApp({ store: new MemoryStore(), classifier: null, html: HTML });

  it("is served, indexable, and in the sitemap", async () => {
    const res = await app.fetch(new Request(`${BASE}/privacy`));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBeNull();
    expect(await res.text()).toContain('rel="canonical"');
    expect(sitemapXml()).toContain("/privacy");
  });

  it("says what actually happens to each thing, and admits what is missing", () => {
    const page = HTML.slice(HTML.indexOf('id="privacy"'), HTML.indexOf('<!-- ===================== Error'));
    for (const heading of ["The file you upload", "Your report", "Who can read your report", "Your account", "Payments", "Cookies", "Getting your data removed"]) {
      expect(page, heading).toContain(heading);
    }
    // The two facts the old copy got wrong.
    expect(page).toMatch(/at most 400 characters/);
    expect(page).toMatch(/Anyone with its link/);
    // And it does not claim to be something it is not.
    expect(page).toMatch(/not a legal privacy policy/);
  });
});

describe("result pages are never indexable", () => {
  it("the HTML carries a noindex meta tag and the response carries X-Robots-Tag", async () => {
    const { app: a } = app();
    const created = (await (await analyze(a)).json()) as PaidEnvelope;
    const res = await a.fetch(new Request(`${BASE}/r/${created.analysis.analysis_id}`, { headers: { accept: "text/html" } }));
    expect(res.headers.get("x-robots-tag")).toBe(NOINDEX_DIRECTIVE);
    const body = await res.text();
    expect(body).toContain(`<meta name="robots" content="${NOINDEX_DIRECTIVE}">`);
    // A noindex page must not also claim to be canonical.
    expect(body).not.toContain("rel=\"canonical\"");
  });

  it("the JSON form of a result carries the header too, for a crawler following a shared link", async () => {
    const { app: a } = app();
    const created = (await (await analyze(a)).json()) as PaidEnvelope;
    for (const path of [`/r/${created.analysis.analysis_id}`, `/api/analyze/${created.analysis.analysis_id}`]) {
      const res = await a.fetch(new Request(`${BASE}${path}`, { headers: { accept: "application/json" } }));
      expect(res.headers.get("x-robots-tag"), path).toBe(NOINDEX_DIRECTIVE);
      expect(res.headers.get("cache-control"), path).toContain("private");
    }
  });

  it("isNoIndexPath covers result and API paths, and nothing else", () => {
    for (const p of ["/r/", "/r/01a0", "/api/", "/api/analyze", "/api/analyze/01a0"]) expect(isNoIndexPath(p), p).toBe(true);
    for (const p of ["/", "/pricing", "/how-it-works", "/robots.txt"]) expect(isNoIndexPath(p), p).toBe(false);
  });
});

describe("indexable pages carry one canonical tag", () => {
  it("the upload page canonicalises to the configured origin, and is not noindex", async () => {
    const { app: a } = app();
    const body = await (await a.fetch(new Request(`${BASE}/`))).text();
    expect(body).toContain(`<link rel="canonical" href="${ORIGIN}/">`);
    expect(body.match(/rel="canonical"/g)).toHaveLength(1);
    expect(body).not.toContain('name="robots"');
    expect((await a.fetch(new Request(`${BASE}/`))).headers.get("x-robots-tag")).toBeNull();
  });

  it("the canonical host comes from the configured origin, not the host the request arrived on", async () => {
    const { app: a } = app();
    const body = await (await a.fetch(new Request("http://some-other-host.example/"))).text();
    expect(body).toContain(`href="${ORIGIN}/"`);
  });
});

describe("robots.txt", () => {
  it("disallows result and API paths and points at the sitemap on this origin", async () => {
    const { app: a } = app();
    const res = await a.fetch(new Request(`${BASE}/robots.txt`));
    expect(res.headers.get("content-type")).toContain("text/plain");
    const txt = await res.text();
    expect(txt).toContain("Disallow: /r/");
    expect(txt).toContain("Disallow: /api/");
    expect(txt).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`);
    expect(txt).toBe(robotsTxt());
  });
});

describe("sitemap.xml", () => {
  it("is generated from the route list and served as XML", async () => {
    const { app: a } = app();
    const res = await a.fetch(new Request(`${BASE}/sitemap.xml`));
    expect(res.headers.get("content-type")).toContain("application/xml");
    const xml = await res.text();
    for (const route of INDEXABLE_ROUTES) expect(xml).toContain(`<loc>${ORIGIN}${route.path}</loc>`);
    expect(xml.match(/<loc>/g)).toHaveLength(INDEXABLE_ROUTES.length);
  });

  // Requirement: the build fails if a result URL ever reaches the sitemap.
  it("never contains a result URL, and throws rather than emitting one", async () => {
    const { app: a } = app();
    const xml = await (await a.fetch(new Request(`${BASE}/sitemap.xml`))).text();
    expect(xml).not.toContain("/r/");
    expect(INDEXABLE_ROUTES.some((r) => isNoIndexPath(r.path))).toBe(false);

    // Adding one to the route list is a hard failure, not a silent leak.
    expect(() => sitemapXml([{ path: "/" }, { path: "/r/01a0a903-8413-7a9e-8484-8da0c13aab60" }])).toThrow(/must never be indexed/);
    expect(() => sitemapXml([{ path: "/api/analyze" }])).toThrow(/no-index routes/);
  });
});

describe("the upload page is real HTML, not an empty shell", () => {
  it("a crawler with no JavaScript still sees the page's content", async () => {
    const { app: a } = app();
    const body = await (await a.fetch(new Request(`${BASE}/`))).text();
    for (const text of ["Inspect my lease", "Drop your lease here", "PDF, Word, or paste the text.", "We don't keep the file you upload"]) {
      expect(body, text).toContain(text);
    }
    // The upload screen is markup, not a div the script fills in later.
    const firstSection = body.slice(body.indexOf('id="upload"'), body.indexOf('id="progress"'));
    expect(firstSection.length).toBeGreaterThan(800);
  });
});
