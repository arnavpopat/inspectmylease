/**
 * smoke.ts — is the deployment actually working?
 *
 *   npx tsx scripts/smoke.ts http://localhost:3001
 *   npx tsx scripts/smoke.ts https://your-domain.com
 *
 * Exercises the paths a reader takes, against a running server, over real
 * HTTP. It is not a substitute for the test suites: it is the thing to run
 * after every configuration change on launch day, because every failure it
 * can find is a misconfiguration rather than a bug — a missing key, an
 * unreachable database, a webhook pointed at the wrong host.
 *
 * It never sends a payment. Checkout is only checked as far as "the server
 * agrees to start one", which is where configuration problems show up.
 *
 * Exits non-zero if anything a reader depends on is broken.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const base = (process.argv[2] ?? "http://localhost:3001").replace(/\/+$/, "");
const results: { name: string; ok: boolean; detail: string; fatal: boolean }[] = [];

function record(name: string, ok: boolean, detail: string, fatal = true): void {
  results.push({ name, ok, detail, fatal });
  const mark = ok ? "ok  " : fatal ? "FAIL" : "warn";
  console.log(`  ${mark}  ${name}${detail ? ` — ${detail}` : ""}`);
}

async function check(name: string, fn: () => Promise<string>, fatal = true): Promise<void> {
  try {
    record(name, true, await fn(), fatal);
  } catch (e) {
    record(name, false, (e as Error).message, fatal);
  }
}

const get = async (path: string): Promise<Response> => fetch(`${base}${path}`, { redirect: "manual" });

const HOSTILE = readFileSync(fileURLToPath(new URL("../engine/test/fixtures/hostile-lease.txt", import.meta.url)), "utf8");
const CONTEXT = { state: "CA", lease_type: "direct", monthly_rent_cents: 240_000, already_signed: false };

async function main(): Promise<void> {
  let analysisId = "";

  console.log(`\nsmoke test against ${base}\n`);

  await check("health", async () => {
    const r = await get("/healthz");
    if (!r.ok) throw new Error(`status ${r.status}`);
    return "";
  });

  // A page that returns 200 and nothing useful is the failure worth
  // catching; the floor is per-path because a robots.txt is meant to be tiny.
  const PAGES: [path: string, minBytes: number, mustContain: string][] = [
    ["/", 2000, "Drop your lease here"],
    ["/privacy", 2000, "What we store"],
    ["/sample", 2000, "This is a sample report"],
    ["/robots.txt", 20, "Disallow"],
    ["/sitemap.xml", 100, "<urlset"],
  ];
  for (const [path, min, needle] of PAGES) {
    await check(`GET ${path}`, async () => {
      const r = await get(path);
      if (!r.ok) throw new Error(`status ${r.status}`);
      const body = await r.text();
      if (body.length < min) throw new Error(`suspiciously short (${body.length} bytes)`);
      if (!body.includes(needle)) throw new Error(`served, but without ${JSON.stringify(needle)}`);
      return `${body.length} bytes`;
    });
  }

  await check("absolute links point at this host, not localhost", async () => {
    // NEXT_PUBLIC_BASE_URL is what every absolute link is built from: the
    // sitemap, Stripe's success and cancel URLs, and emailed sign-in links.
    // Unset in production, payment sends the reader to a machine that is not
    // there — and nothing else fails loudly enough to notice.
    if (new URL(base).hostname === "localhost" || new URL(base).hostname === "127.0.0.1") return "skipped locally";
    const body = await (await get("/robots.txt")).text();
    const link = /Sitemap:\s*(\S+)/.exec(body)?.[1] ?? "";
    if (link === "") throw new Error("robots.txt names no sitemap");
    if (!link.startsWith(base)) throw new Error(`sitemap points at ${link}; set NEXT_PUBLIC_BASE_URL`);
    return link;
  });

  await check("the sample report is not mock or template prose", async () => {
    const r = await get("/sample-report.json");
    if (!r.ok) throw new Error(`status ${r.status}`);
    const text = await r.text();
    if (text.includes("mock worst case")) throw new Error("built with --llm=mock; rebuild with --llm=anthropic");
    return "";
  });

  await check("analyze a hostile lease", async () => {
    const form = new FormData();
    form.set("text", HOSTILE);
    form.set("context", JSON.stringify(CONTEXT));
    const r = await fetch(`${base}/api/analyze`, { method: "POST", body: form });
    if (!r.ok) throw new Error(`status ${r.status}: ${(await r.text()).slice(0, 160)}`);
    const body = (await r.json()) as { analysis: { analysis_id: string; score: { overall: number; band: string }; flags?: unknown[] }; meta: { purchasable: boolean; source_document_retained: boolean } };
    analysisId = body.analysis.analysis_id;
    if (body.meta.source_document_retained !== false) throw new Error("meta says the document was retained");
    if (body.analysis.score.band !== "lawyer") throw new Error(`expected band lawyer, got ${body.analysis.score.band}`);
    return `score ${body.analysis.score.overall} ${body.analysis.score.band}`;
  });

  await check("a real PDF is read, not just pasted text", async () => {
    // This is the check that would have caught the bundler eating pdfjs:
    // pasted text worked throughout, and every PDF upload failed.
    // Deliberately a SMALL pdf. The big corpus files are over the 4.5 MB
    // serverless request cap, so uploading one tests the platform's limit
    // rather than our PDF reader — which is what this check is for.
    const pdf = readFileSync(fileURLToPath(new URL("../engine/test/corpus/gptmadelease.pdf", import.meta.url)));
    const form = new FormData();
    form.set("file", new File([pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer], "lease.pdf", { type: "application/pdf" }));
    form.set("context", JSON.stringify({ lease_type: "unknown", already_signed: false }));
    const r = await fetch(`${base}/api/analyze`, { method: "POST", body: form });
    const body = (await r.json()) as { analysis?: { document: { page_count: number; extraction_method: string } }; error?: { code: string; detail?: string } };
    // The detail only comes back when DEBUG_EXTRACTION=1 is set on the
    // server; without it, all a hosted failure tells you is "broken".
    if (body.error) throw new Error(`${body.error.code} — the PDF reader is broken in this build${body.error.detail ? `: ${body.error.detail}` : ""}`);
    if (body.analysis?.document.extraction_method !== "native_pdf") throw new Error(`extracted as ${body.analysis?.document.extraction_method}`);
    return `${body.analysis.document.page_count} pages`;
  });

  await check("the paywall holds", async () => {
    if (!analysisId) throw new Error("no analysis to check");
    const r = await get(`/api/analyze/${analysisId}`);
    if (!r.ok) throw new Error(`status ${r.status}`);
    const body = (await r.json()) as { analysis: Record<string, unknown>; meta: { purchasable: boolean; price_cents: number } };
    if (Array.isArray(body.analysis["flags"])) throw new Error("findings were served to an anonymous reader");
    if (!body.meta.purchasable) throw new Error("a hostile lease should be purchasable");
    return `gated, ${body.meta.price_cents} cents`;
  });

  await check("the report page renders, and asks for an account first", async () => {
    const r = await get(`/r/${analysisId}`);
    if (!r.ok) throw new Error(`status ${r.status}`);
    const html = await r.text();
    if (html.includes('class="card ')) throw new Error("findings rendered on a gated report");
    // Signed out, the step before the paywall is the account. The buy panel
    // comes after that, so its absence here is the flow working.
    const asksForAccount = html.includes("Create an account");
    const offersToBuy = html.includes("Read the whole thing");
    if (!asksForAccount && !offersToBuy) throw new Error("a gated report offered neither an account nor a way to pay");
    return asksForAccount ? "account step shown" : "buy panel shown";
  });

  await check("result pages are not indexable", async () => {
    const r = await get(`/api/analyze/${analysisId}`);
    const tag = r.headers.get("x-robots-tag") ?? "";
    if (!tag.includes("noindex")) throw new Error(`x-robots-tag is ${JSON.stringify(tag)}`);
    return tag;
  });

  await check("the rate limiter refuses eventually", async () => {
    // Cheap requests against the auth route rather than analyze, which costs
    // a model call each time.
    let refused = false;
    for (let i = 0; i < 12 && !refused; i++) {
      const r = await fetch(`${base}/api/auth/request`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `smoke+${i}@example.com` }) });
      if (r.status === 429) refused = true;
    }
    if (!refused) throw new Error("12 requests in a row were all allowed; on more than one instance this means no limit");
    return "429 seen";
  });

  await check("checkout is configured", async () => {
    const r = await fetch(`${base}/api/checkout`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ analysis_id: analysisId, plan: "single" }) });
    const body = (await r.json()) as { url?: string; error?: { code?: string } };
    if (body.error?.code === "checkout_unavailable") throw new Error("Stripe keys are not set, so nothing can be bought");
    if (!r.ok || !body.url) throw new Error(`no checkout url: ${JSON.stringify(body).slice(0, 160)}`);
    if (!body.url.startsWith("https://")) throw new Error(`checkout url looks wrong: ${body.url}`);
    return "a hosted page was created";
  }, false);

  const failed = results.filter((r) => !r.ok && r.fatal);
  const warned = results.filter((r) => !r.ok && !r.fatal);
  console.log(`\n${results.length - failed.length - warned.length} passed, ${warned.length} warning, ${failed.length} failed\n`);
  if (warned.length) console.log("warnings do not block a launch, but they mean something is switched off.\n");
  process.exit(failed.length > 0 ? 1 : 0);
}

main().catch((e: unknown) => {
  console.error("smoke test could not run:", e);
  process.exit(1);
});
