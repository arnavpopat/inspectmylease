/**
 * The site's origin is decided in one place, and every absolute link is
 * built from it. The last test here is the rule itself: no protocol or host
 * literal of our own appears anywhere else in the codebase.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createMockClassifier , type AnalysisResult } from "@inspectmylease/engine";
import { DEV_BASE_URL, absoluteUrl, baseUrl } from "../../lib/origin";
import { createApp, type AnalyzeEnvelope } from "../src/app";

/** These suites view as a paid tier, so the analysis is always the full shape. */
type PaidEnvelope = AnalyzeEnvelope & { analysis: AnalysisResult };
import { MemoryStore } from "../src/store";

const ENV_KEYS = ["NEXT_PUBLIC_BASE_URL", "VERCEL_URL"] as const;
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k]!;
  }
});
const setEnv = (v: Partial<Record<(typeof ENV_KEYS)[number], string>>): void => {
  for (const k of ENV_KEYS) delete process.env[k];
  for (const [k, val] of Object.entries(v)) process.env[k] = val;
};

describe("baseUrl", () => {
  it("prefers NEXT_PUBLIC_BASE_URL and strips a trailing slash", () => {
    setEnv({ NEXT_PUBLIC_BASE_URL: "https://inspectmylease.com/" });
    expect(baseUrl()).toBe("https://inspectmylease.com");
  });

  it("falls back to VERCEL_URL so a preview deploy resolves to itself", () => {
    setEnv({ VERCEL_URL: "inspectmylease-git-paywall-arnav.vercel.app" });
    expect(baseUrl()).toBe("https://inspectmylease-git-paywall-arnav.vercel.app");
    // Vercel omits the protocol, but tolerate one if it ever appears.
    setEnv({ VERCEL_URL: "https://preview.vercel.app" });
    expect(baseUrl()).toBe("https://preview.vercel.app");
  });

  it("an explicit base URL wins over VERCEL_URL", () => {
    setEnv({ NEXT_PUBLIC_BASE_URL: "https://inspectmylease.com", VERCEL_URL: "preview.vercel.app" });
    expect(baseUrl()).toBe("https://inspectmylease.com");
  });

  it("falls back to the local development origin, which is the value in .env.example", () => {
    setEnv({});
    expect(baseUrl()).toBe(DEV_BASE_URL);
    const example = readFileSync(new URL("../../.env.example", import.meta.url), "utf8");
    expect(example).toContain(`NEXT_PUBLIC_BASE_URL=${DEV_BASE_URL}`);
  });

  it("treats an empty value as unset", () => {
    setEnv({ NEXT_PUBLIC_BASE_URL: "   ", VERCEL_URL: "" });
    expect(baseUrl()).toBe(DEV_BASE_URL);
  });

  it("refuses a value that would produce broken links, rather than shipping one", () => {
    for (const bad of ["inspectmylease.com", "ftp://inspectmylease.com", "https://inspectmylease.com/app", "https://inspectmylease.com?x=1", "not a url"]) {
      setEnv({ NEXT_PUBLIC_BASE_URL: bad });
      expect(() => baseUrl(), bad).toThrow(/NEXT_PUBLIC_BASE_URL/);
    }
  });

  it("absoluteUrl joins with exactly one slash", () => {
    setEnv({ NEXT_PUBLIC_BASE_URL: "https://inspectmylease.com" });
    expect(absoluteUrl("/r/abc")).toBe("https://inspectmylease.com/r/abc");
    expect(absoluteUrl("r/abc")).toBe("https://inspectmylease.com/r/abc");
  });
});

describe("the API publishes the absolute link", () => {
  it("meta.share_url is built from baseUrl, and the page uses it rather than deriving a host", async () => {
    setEnv({ NEXT_PUBLIC_BASE_URL: "https://inspectmylease.com" });
    const app = createApp({ store: new MemoryStore(), classifier: createMockClassifier() });
    const res = await app.fetch(
      new Request("http://any-host.internal/api/analyze", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "7. ENTRY. Landlord may enter the premises at any time without notice.", context: {} }),
      }),
      { ip: "9.9.9.9" },
    );
    const body = (await res.json()) as PaidEnvelope;
    // The host the request arrived on is irrelevant; the canonical origin wins.
    expect(body.meta.share_url).toBe(`https://inspectmylease.com/r/${body.analysis.analysis_id}`);
    expect(body.meta.result_url).toBe(`/r/${body.analysis.analysis_id}`);

    const page = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
    expect(page).toContain("meta.share_url");
    expect(page).not.toContain("location.origin");
  });
});

describe("no protocol or host literal of our own appears anywhere else", () => {
  const ROOT = new URL("../../", import.meta.url).pathname;
  // `.next` is Next's build output: generated file headers and vendored
  // comments, not source anyone writes. Scanning it would only ever report
  // the repository's own absolute path back at us.
  const SKIP_DIRS = new Set(["node_modules", ".git", "corpus", "goldens", "data", ".vite", ".next"]);
  // The one place the origin is decided, the file that documents it, and
  // this file, which has to name the values in order to assert on them.
  // scripts/smoke.ts is allowed for the same reason this file is: it has to
  // name localhost in order to know when NOT to check that a deployment's
  // absolute links point somewhere real.
  const ALLOWED = new Set(["lib/origin.ts", ".env.example", "api/test/origin.test.ts", "api/test/indexing.test.ts", "scripts/smoke.ts"]);
  const OURS = /localhost|inspectmylease\.com|willigetscrewed|vercel\.app|VERCEL_URL|location\.origin/;
  // Third-party addresses that are not our origin: the font host, OOXML
  // namespace identifiers, the synthetic host tests use to build a Request,
  // and Stripe's own hosted pages.
  //
  // Stripe's domain is allowed because it is not a link back to us, which is
  // what this rule protects. Where Stripe sends the reader afterwards — the
  // success and cancel URLs — is our origin, and those are built in
  // api/src/checkout.ts from lib/origin and asserted in checkout.test.ts.
  const THIRD_PARTY = /^https?:\/\/(fonts\.googleapis\.com|fonts\.gstatic\.com|schemas\.openxmlformats\.org|www\.sitemaps\.org|test\.local|checkout\.stripe\.com|api\.stripe\.com)/;

  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      if (SKIP_DIRS.has(name)) continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full, out);
      // `next-env.d.ts` is regenerated by Next on every build and carries a
      // link to its own documentation; it is not a file anyone edits.
      // `pdf-worker.json` is pdfjs's worker, vendored under a .json name so
      // Next's file tracing will ship it; it is a build artifact full of
      // other people's URLs, not source anyone writes.
      else if (/\.(ts|html|json)$/.test(name) && !["package-lock.json", "next-env.d.ts", "pdf-worker.json"].includes(name)) out.push(full);
    }
    return out;
  }

  it("Stripe's return URLs are ours, and are built from lib/origin", () => {
    // The rule that matters for payments: wherever Stripe sends someone
    // back to, that address is built here and nowhere else.
    const src = readFileSync(new URL("../src/checkout.ts", import.meta.url), "utf8");
    expect(src).toContain('from "../../lib/origin"');
    expect(src).toMatch(/successUrl[\s\S]{0,120}absoluteUrl/);
    expect(src).toMatch(/cancelUrl[\s\S]{0,120}absoluteUrl/);
    // And no address of ours is written down in it.
    expect(src).not.toMatch(/localhost|inspectmylease\.com|vercel\.app/);
  });

  it("magic links and session cookies name no host of their own", () => {
    // A sign-in link that hardcoded a host would send someone from a
    // preview deployment into production, signed in there instead.
    const src = readFileSync(new URL("../src/auth.ts", import.meta.url), "utf8");
    expect(src).toContain('from "../../lib/origin"');
    expect(src).toMatch(/magicLink[\s\S]{0,120}baseUrl\(\)/);
    expect(src).not.toMatch(/localhost|inspectmylease\.com|vercel\.app/);
    // The cookie's Secure flag comes from the same place, not from a
    // protocol literal copied into the cookie builder.
    expect(src).toContain("isSecureOrigin()");
  });

  it("holds across the repository", () => {
    const offenders: string[] = [];
    for (const file of walk(ROOT)) {
      const rel = relative(ROOT, file);
      if (ALLOWED.has(rel)) continue;
      for (const [i, line] of readFileSync(file, "utf8").split("\n").entries()) {
        const where = `${rel}:${i + 1}  ${line.trim().slice(0, 90)}`;
        if (OURS.test(line)) offenders.push(where);
        // Any other protocol literal is a would-be link that should have
        // been built from lib/origin, unless it is a known third party.
        for (const url of line.match(/https?:\/\/[^"'\s)<>`]*/g) ?? []) {
          if (!THIRD_PARTY.test(url)) offenders.push(`${where}   <- ${url}`);
        }
      }
    }
    expect(offenders, `build these from lib/origin instead:\n${offenders.join("\n")}`).toEqual([]);
  });
});
