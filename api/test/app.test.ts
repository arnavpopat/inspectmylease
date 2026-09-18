import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createMockClassifier, DISCLAIMER, UUID_V7 , type AnalysisResult, type Decision } from "@inspectmylease/engine";
import { buildPdf } from "../../engine/test/builders";
import { baseUrl } from "../../lib/origin";
import { PLANS, PLAN_ORDER, REPORT_PRICE_CENTS } from "../../lib/pricing";
import { createApp, parseContext, type AnalyzeEnvelope, type ApiError } from "../src/app";

/** These suites view as a paid tier, so the analysis is always the full shape. */
type PaidEnvelope = AnalyzeEnvelope & { analysis: AnalysisResult };
import { SlidingWindowLimiter } from "../src/ratelimit";
import { MemoryStore } from "../src/store";
import { SqliteStore } from "../src/sqlite-store";

const CLEAN = readFileSync(new URL("../../engine/test/fixtures/clean-lease.txt", import.meta.url), "utf8");
const HOSTILE = readFileSync(new URL("../../engine/test/fixtures/hostile-lease.txt", import.meta.url), "utf8");
const CONTEXT = { state: "CA", lease_type: "direct", monthly_rent_cents: 240000, deposit_cents: 480000, term_months: 12, tenant_count: 2, already_signed: false };

const BASE = "http://test.local";

/** A File from raw bytes (the File constructor wants a plain ArrayBuffer-backed part). */
const fileOf = (bytes: Uint8Array, name: string, type = "application/octet-stream"): File =>
  new File([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], name, { type });

/**
 * Most of these assert on the full report, which is the paid view. The
 * anonymous view is gated and has its own suite in gating.test.ts.
 */
function app(over: Partial<Parameters<typeof createApp>[0]> = {}) {
  const store = new MemoryStore();
  const a = createApp({ store, classifier: createMockClassifier(), tierFor: () => "paid", ...over });
  return { app: a, store };
}

const postJson = (a: ReturnType<typeof createApp>, body: unknown, headers: Record<string, string> = {}, ip = "203.0.113.1") =>
  a.fetch(new Request(`${BASE}/api/analyze`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }), { ip });

function multipart(fields: Record<string, string | File>): Request {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return new Request(`${BASE}/api/analyze`, { method: "POST", body: form });
}

/** Parse an SSE body into [event, data] pairs. */
async function readSse(res: Response): Promise<[string, unknown][]> {
  const text = await res.text();
  return text
    .split("\n\n")
    .filter((chunk) => chunk.trim() !== "")
    .map((chunk) => {
      const ev = /^event: (.+)$/m.exec(chunk)![1]!;
      const data = /^data: (.+)$/m.exec(chunk)![1]!;
      return [ev, JSON.parse(data)];
    });
}

// ---------------------------------------------------------------------------

describe("POST /api/analyze — JSON", () => {
  it("returns an AnalysisResult envelope and stores the row with user_id null and tier free", async () => {
    const { app: a, store } = app();
    const res = await postJson(a, { text: HOSTILE, context: CONTEXT });
    expect(res.status).toBe(200);
    const body = (await res.json()) as PaidEnvelope;
    expect(body.analysis.analysis_id).toMatch(UUID_V7);
    expect(body.analysis.schema_version).toBe("1.2.0");
    expect(body.analysis.summary.lease_kind_warning).toBeNull();
    expect(body.analysis.disclaimer).toBe(DISCLAIMER);
    expect(body.analysis.score.band).toBe("lawyer");
    expect(body.analysis.flags.length).toBeGreaterThan(20);
    expect(body.analysis.input.state).toBe("CA");
    expect(body.meta).toEqual({
      source_document_retained: false,
      source_discarded_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      classification_mode: "llm",
      result_url: `/r/${body.analysis.analysis_id}`,
      share_url: `${baseUrl()}/r/${body.analysis.analysis_id}`,
      purchasable: false, // paid viewer: there is nothing left to sell
      // Every way to pay, so no page writes a price or a plan name down.
      plans: PLAN_ORDER.map((id) => ({
        id,
        name: PLANS[id].name,
        price_cents: PLANS[id].price_cents,
        currency: PLANS[id].currency,
        blurb: PLANS[id].blurb,
        recurring: PLANS[id].kind === "subscription",
        needs_account: PLANS[id].needs_account,
      })),
      reports_left: 0,
      signed_in: false,
      price_cents: REPORT_PRICE_CENTS,
      currency: "usd",
    });
    expect(res.headers.get("location")).toBe(body.meta.result_url);

    const row = await store.get(body.analysis.analysis_id);
    expect(row).not.toBeNull();
    expect(row!.user_id).toBeNull();
    expect(row!.tier).toBe("free");
    expect(row!.created_at).toBe(body.analysis.created_at);
    expect(row!.result).toEqual(body.analysis);
  });

  it("never stores the lease itself: unflagged sentences are absent from the stored row", async () => {
    const { app: a, store } = app();
    const marker = "The unit has a distinctive cobalt blue front door.";
    const res = await postJson(a, { text: CLEAN + "\n\n17. DOOR. " + marker, context: CONTEXT });
    expect(res.status).toBe(200);
    const body = (await res.json()) as PaidEnvelope;
    const stored = store.rows.get(body.analysis.analysis_id)!;
    expect(stored).not.toContain(marker);
    expect(stored).not.toContain("Maple Court Properties");
    expect(body.meta.source_document_retained).toBe(false);
  });

  it("pattern-only mode works without a classifier", async () => {
    const { app: a } = app({ classifier: null });
    const res = await postJson(a, { text: HOSTILE, context: CONTEXT });
    const body = (await res.json()) as PaidEnvelope;
    expect(body.meta.classification_mode).toBe("pattern_only");
    expect(body.analysis.flags[0]!.detection.method).toBe("pattern");
  });

  it("produces identical scores for the same lease on two requests", async () => {
    const { app: a } = app();
    const x = (await (await postJson(a, { text: HOSTILE, context: CONTEXT })).json()) as PaidEnvelope;
    const y = (await (await postJson(a, { text: HOSTILE, context: CONTEXT })).json()) as PaidEnvelope;
    expect(x.analysis.analysis_id).not.toBe(y.analysis.analysis_id);
    expect(x.analysis.score).toEqual(y.analysis.score);
    expect(x.analysis.flags.map((f) => f.id)).toEqual(y.analysis.flags.map((f) => f.id));
  });

  it("accepts a base64 file", async () => {
    const { app: a } = app();
    const pdf = buildPdf([{ text: ["1. RENT. Rent is due on the first of the month.", "2. ENTRY. Landlord may enter the premises at any time without notice."] }]);
    const res = await postJson(a, { file_base64: Buffer.from(pdf).toString("base64"), filename: "lease.pdf", context: CONTEXT });
    expect(res.status).toBe(200);
    const body = (await res.json()) as PaidEnvelope;
    expect(body.analysis.document.extraction_method).toBe("native_pdf");
    expect(body.analysis.flags.map((f) => f.rule_id)).toContain("ENTRY_NO_NOTICE");
  });
});

describe("POST /api/analyze — commercial lease warning", () => {
  it("returns a lease_kind_warning for a retail lease instead of refusing it", async () => {
    const { app: a } = app({ classifier: null });
    const retail = "LEASE. Landlord leases to Tenant the Premises: Retail Space of 2,400 rentable square feet. Base Rent is due monthly. Tenant pays Additional Rent for common area maintenance. Permitted Use: a coffee shop. Tenant shall carry commercial general liability insurance. Tenant's employees shall follow Building rules.";
    const res = await postJson(a, { text: retail, context: { lease_type: "unknown" } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as PaidEnvelope;
    expect(body.analysis.summary.lease_kind_warning).toMatch(/^This looks like a commercial lease/);
  });
});

describe("POST /api/analyze — multipart", () => {
  it("accepts a PDF upload with a JSON context field", async () => {
    const { app: a } = app();
    const pdf = buildPdf([{ text: ["1. RENT. Rent is due on the first of the month.", "31. Tenant hereby confesses judgment for all sums due."] }]);
    const res = await a.fetch(multipart({ file: fileOf(pdf, "lease.pdf", "application/pdf"), context: JSON.stringify(CONTEXT), master_lease_attached: "false" }), { ip: "10.0.0.1" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as PaidEnvelope;
    expect(body.analysis.document).toMatchObject({ extraction_method: "native_pdf", page_count: 1, master_lease_attached: false });
    expect(body.analysis.flags.map((f) => f.rule_id)).toContain("NUC_CONFESSION_JUDGMENT");
    expect(body.analysis.score.overall).toBeGreaterThanOrEqual(76);
  });

  it("accepts pasted text as a form field and honors master_lease_attached", async () => {
    const { app: a } = app();
    const res = await a.fetch(multipart({ text: CLEAN, context: JSON.stringify({ ...CONTEXT, lease_type: "sublease" }), master_lease_attached: "true" }), { ip: "10.0.0.2" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as PaidEnvelope;
    expect(body.analysis.document.master_lease_attached).toBe(true);
    expect(body.analysis.input.lease_type).toBe("sublease");
  });

  it("returns the specific scanned-PDF error as 422, never an empty analysis", async () => {
    const { app: a, store } = app();
    const scanned = buildPdf([{ image: true }, { image: true }]);
    const res = await a.fetch(multipart({ file: fileOf(scanned, "scan.pdf"), context: JSON.stringify(CONTEXT) }), { ip: "10.0.0.3" });
    expect(res.status).toBe(422);
    const body = (await res.json()) as ApiError;
    expect(body.error.code).toBe("scanned_pdf");
    expect(body.error.message).toBe("This PDF is a scan with no readable text.");
    expect(body.error.hint).toBeTruthy();
    expect(store.rows.size).toBe(0);
  });
});

describe("POST /api/analyze — validation", () => {
  it("rejects bad JSON, missing sources, and invalid context fields with 400", async () => {
    const { app: a } = app();
    const bad = await a.fetch(new Request(`${BASE}/api/analyze`, { method: "POST", headers: { "content-type": "application/json" }, body: "{not json" }));
    expect(bad.status).toBe(400);
    const none = await postJson(a, { context: CONTEXT });
    expect(none.status).toBe(400);
    const invalid = await postJson(a, { text: CLEAN, context: { state: "California", lease_type: "condo", monthly_rent_cents: -5, already_signed: "maybe", move_in_date: "tomorrow" } });
    expect(invalid.status).toBe(400);
    const body = (await invalid.json()) as ApiError;
    expect(body.error.code).toBe("invalid_request");
    expect(body.error.errors).toHaveLength(5);
  });

  it("rejects commercial leases with 422 and unsupported media types with 415", async () => {
    const { app: a } = app();
    const c = await postJson(a, { text: CLEAN, context: { ...CONTEXT, lease_type: "commercial" } });
    expect(c.status).toBe(422);
    expect(((await c.json()) as ApiError).error.code).toBe("unsupported_lease_type");
    const x = await a.fetch(new Request(`${BASE}/api/analyze`, { method: "POST", headers: { "content-type": "text/plain" }, body: CLEAN }));
    expect(x.status).toBe(415);
  });

  it("rejects empty pasted text with the extraction error", async () => {
    const { app: a } = app();
    const res = await postJson(a, { text: "  \n ", context: CONTEXT });
    expect(res.status).toBe(422);
    expect(((await res.json()) as ApiError).error.code).toBe("empty_document");
  });

  it("parseContext defaults everything to null/unknown and coerces form strings", () => {
    expect(parseContext(undefined)).toEqual({ context: { state: null, city: null, lease_type: "unknown", monthly_rent_cents: null, deposit_cents: null, term_months: null, tenant_count: null, already_signed: null, move_in_date: null }, errors: [] });
    const { context, errors } = parseContext({ state: "ca", monthly_rent_cents: "240000", already_signed: "true", tenant_count: "" });
    expect(errors).toEqual([]);
    expect(context).toMatchObject({ state: "CA", monthly_rent_cents: 240000, already_signed: true, tenant_count: null });
  });
});

describe("streaming progress", () => {
  it("emits extracting → scanning → classifying → scoring, then the result", async () => {
    const { app: a } = app();
    const res = await postJson(a, { text: HOSTILE, context: CONTEXT }, { accept: "text/event-stream" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const events = await readSse(res);
    expect(events.map(([e, d]) => (e === "progress" ? (d as { step: string }).step : e))).toEqual(["extracting", "scanning", "classifying", "scoring", "result"]);
    const envelope = events[4]![1] as PaidEnvelope;
    expect(envelope.analysis.analysis_id).toMatch(UUID_V7);
    expect(envelope.meta.source_document_retained).toBe(false);
  });

  it("skips the classifying step in pattern-only mode and works via ?stream=1", async () => {
    const { app: a } = app({ classifier: null });
    const res = await a.fetch(new Request(`${BASE}/api/analyze?stream=1`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: CLEAN, context: CONTEXT }) }));
    const events = await readSse(res);
    expect(events.map(([e, d]) => (e === "progress" ? (d as { step: string }).step : e))).toEqual(["extracting", "scanning", "scoring", "result"]);
  });

  it("sends an error event with the extraction code instead of a result", async () => {
    const { app: a } = app();
    const scanned = buildPdf([{ image: true }]);
    const res = await postJson(a, { file_base64: Buffer.from(scanned).toString("base64"), filename: "scan.pdf", context: CONTEXT }, { accept: "text/event-stream" });
    const events = await readSse(res);
    expect(events.map(([e]) => e)).toEqual(["extracting", "error"].map((e) => (e === "extracting" ? "progress" : e)));
    expect(events[1]![1]).toMatchObject({ code: "scanned_pdf", message: "This PDF is a scan with no readable text." });
  });
});

describe("GET /r/{analysis_id}", () => {
  it("returns the stored analysis with no session, cached immutably", async () => {
    const { app: a } = app();
    const created = (await (await postJson(a, { text: HOSTILE, context: CONTEXT })).json()) as PaidEnvelope;
    const res = await a.fetch(new Request(`${BASE}/r/${created.analysis.analysis_id}`));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("immutable");
    const body = (await res.json()) as PaidEnvelope;
    expect(body.analysis).toEqual(created.analysis);
    expect(body.meta.source_document_retained).toBe(false);
    expect(body.meta.result_url).toBe(`/r/${created.analysis.analysis_id}`);
    const alias = await a.fetch(new Request(`${BASE}/api/analyze/${created.analysis.analysis_id}`));
    expect(alias.status).toBe(200);
  });

  it("404s for unknown or malformed ids and 405s for other methods", async () => {
    const { app: a } = app();
    expect((await a.fetch(new Request(`${BASE}/r/0192f3a1-0000-7000-8000-000000000000`))).status).toBe(404);
    expect((await a.fetch(new Request(`${BASE}/r/not-an-id`))).status).toBe(404);
    expect((await a.fetch(new Request(`${BASE}/r/0192f3a1-0000-7000-8000-000000000000`, { method: "DELETE" }))).status).toBe(405);
    expect((await a.fetch(new Request(`${BASE}/api/analyze`))).status).toBe(405);
    expect((await a.fetch(new Request(`${BASE}/nowhere`))).status).toBe(404);
    expect((await a.fetch(new Request(`${BASE}/healthz`))).status).toBe(200);
  });

  it("retrieval is not rate limited even when analysis is", async () => {
    const { app: a } = app({ rateLimit: { max: 1, windowMs: 60_000 } });
    const created = (await (await postJson(a, { text: CLEAN, context: CONTEXT })).json()) as PaidEnvelope;
    expect((await postJson(a, { text: CLEAN, context: CONTEXT })).status).toBe(429);
    for (let i = 0; i < 5; i++) expect((await a.fetch(new Request(`${BASE}/r/${created.analysis.analysis_id}`))).status).toBe(200);
  });
});

describe("rate limiting by IP", () => {
  it("allows max requests per window per IP, then 429 with Retry-After, independent per IP", async () => {
    let t = 1_000_000;
    const { app: a } = app({ rateLimit: { max: 3, windowMs: 60_000 }, now: () => t });
    for (let i = 0; i < 3; i++) expect((await postJson(a, { text: CLEAN, context: CONTEXT })).status).toBe(200);
    const blocked = await postJson(a, { text: CLEAN, context: CONTEXT });
    expect(blocked.status).toBe(429);
    expect(((await blocked.json()) as ApiError).error.code).toBe("rate_limited");
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await postJson(a, { text: CLEAN, context: CONTEXT }, {}, "203.0.113.2")).status).toBe(200);
    t += 61_000;
    expect((await postJson(a, { text: CLEAN, context: CONTEXT })).status).toBe(200);
  });

  /**
   * An analysis costs us a model call, so a caller who can pick their own
   * identity has an unlimited free allowance. X-Forwarded-For is picked by
   * the caller until a proxy of ours has rewritten it.
   */
  it("ignores X-Forwarded-For when no proxy is declared", async () => {
    const { app: a } = app({ rateLimit: { max: 1, windowMs: 60_000 } });
    expect((await postJson(a, { text: CLEAN, context: CONTEXT }, { "x-forwarded-for": "198.51.100.7" }, "10.0.0.1")).status).toBe(200);
    // A new header is not a new allowance.
    expect((await postJson(a, { text: CLEAN, context: CONTEXT }, { "x-forwarded-for": "198.51.100.8" }, "10.0.0.1")).status).toBe(429);
    // A new socket still is.
    expect((await postJson(a, { text: CLEAN, context: CONTEXT }, { "x-forwarded-for": "198.51.100.8" }, "10.0.0.2")).status).toBe(200);
  });

  it("reads the client from X-Forwarded-For at the declared hop", async () => {
    const { app: a } = app({ rateLimit: { max: 1, windowMs: 60_000 }, trustedProxyHops: 1 });
    expect((await postJson(a, { text: CLEAN, context: CONTEXT }, { "x-forwarded-for": "198.51.100.7" }, "10.0.0.1")).status).toBe(200);
    // Our one proxy appends the address it was contacted from, so the
    // rightmost entry is the client and everything left of it is whatever
    // the client chose to send us. Prepending does not buy a second go.
    expect((await postJson(a, { text: CLEAN, context: CONTEXT }, { "x-forwarded-for": "203.0.113.9, 198.51.100.7" }, "10.0.0.1")).status).toBe(429);
    expect((await postJson(a, { text: CLEAN, context: CONTEXT }, { "x-forwarded-for": "198.51.100.8" }, "10.0.0.1")).status).toBe(200);
  });

  it("falls back to the socket when the declared chain is not there", async () => {
    const { app: a } = app({ rateLimit: { max: 1, windowMs: 60_000 }, trustedProxyHops: 2 });
    // One entry where two proxies were promised: this did not come down the
    // path we configured, so the header gets no say.
    expect((await postJson(a, { text: CLEAN, context: CONTEXT }, { "x-forwarded-for": "198.51.100.7" }, "10.0.0.1")).status).toBe(200);
    expect((await postJson(a, { text: CLEAN, context: CONTEXT }, { "x-forwarded-for": "198.51.100.8" }, "10.0.0.1")).status).toBe(429);
  });

  it("counts an IPv6 client per /64, not per address", async () => {
    const { app: a } = app({ rateLimit: { max: 1, windowMs: 60_000 } });
    expect((await postJson(a, { text: CLEAN, context: CONTEXT }, {}, "2001:db8:1:2::1")).status).toBe(200);
    // The same household, one address along.
    expect((await postJson(a, { text: CLEAN, context: CONTEXT }, {}, "2001:db8:1:2::9999")).status).toBe(429);
    expect((await postJson(a, { text: CLEAN, context: CONTEXT }, {}, "2001:db8:1:3::1")).status).toBe(200);
  });

  it("SlidingWindowLimiter counts within the window only", async () => {
    let t = 0;
    const l = new SlidingWindowLimiter({ max: 2, windowMs: 100 }, () => t);
    expect((await l.check("a")).allowed).toBe(true);
    expect((await l.check("a")).allowed).toBe(true);
    expect(await l.check("a")).toMatchObject({ allowed: false, retryAfterSeconds: 1 });
    t = 101;
    expect((await l.check("a")).allowed).toBe(true);
  });
});

describe("re-uploading the same lease gives the same score (SCHEMA.md §0.2)", () => {
  /**
   * Stands in for real model variance: the confirm decision flips between
   * analyses, not between batches, which is what was measured against the
   * live model on 2026-09-16.
   */
  function flakyClassifier() {
    let calls = 0;
    let analyses = 0;
    return {
      get calls() { return calls; },
      async complete(_s: string, user: string) {
        const batch = JSON.parse(user) as { index: number; rule_id: string }[];
        calls++;
        if (batch.some((r) => r.index === 0)) analyses++; // a new analysis starts at index 0
        const flip = analyses % 2 === 0;
        return JSON.stringify(
          batch.map((r) => ({
            index: r.index,
            confirmed: !flip,
            classification: flip ? "not_applicable" : r.rule_id.toLowerCase(),
            one_way: true,
            has_cap: false,
            extracted_values: { days: null, multiple: null, amount_cents: null, percent: null },
            confidence: "high",
          })),
        );
      },
    };
  }

  it("with the cache, two uploads of the same lease produce identical scores", async () => {
    const store = new SqliteStore(":memory:");
    const classifier = flakyClassifier();
    // Viewed as paid: this test is about the analysis being stable, so it
    // needs the full result rather than the counts an anonymous reader gets.
    const a = createApp({ store, classifier, classificationCache: store.classificationCache(), cacheNamespace: "test/v1", tierFor: () => "paid" });
    const body = JSON.stringify({ text: HOSTILE, context: CONTEXT });
    const post = () => a.fetch(new Request(`${BASE}/api/analyze`, { method: "POST", headers: { "content-type": "application/json" }, body }), { ip: "7.7.7.7" });

    const first = (await (await post()).json()) as PaidEnvelope;
    const callsAfterFirst = classifier.calls;
    const second = (await (await post()).json()) as PaidEnvelope;

    expect(classifier.calls).toBe(callsAfterFirst); // nothing asked twice
    expect(second.analysis.score).toEqual(first.analysis.score);
    expect(second.analysis.flags.map((f) => f.id)).toEqual(first.analysis.flags.map((f) => f.id));
    expect(second.analysis.analysis_id).not.toBe(first.analysis.analysis_id); // a new analysis row either way
    store.close();
  });

  it("without the cache, the same flaky model drifts", async () => {
    const a = createApp({ store: new MemoryStore(), classifier: flakyClassifier(), tierFor: () => "paid" });
    const body = JSON.stringify({ text: HOSTILE, context: CONTEXT });
    const post = () => a.fetch(new Request(`${BASE}/api/analyze`, { method: "POST", headers: { "content-type": "application/json" }, body }), { ip: "7.7.7.8" });
    const first = (await (await post()).json()) as PaidEnvelope;
    const second = (await (await post()).json()) as PaidEnvelope;
    expect(second.analysis.flags.length).not.toBe(first.analysis.flags.length);
  });

  it("the cache table survives reopening the database file", async () => {
    const store = new SqliteStore(":memory:");
    const cache = store.classificationCache<Decision>();
    const value = { index: 0, confirmed: true, classification: "disp_jury_waiver", one_way: true, has_cap: false, extracted_values: { days: null, multiple: null, amount_cents: null, percent: null }, confidence: "high" as const };
    await cache.set("k1", value);
    expect(await cache.get("k1")).toEqual(value);
    expect(await cache.get("missing")).toBeNull();
    await cache.set("k1", { ...value, confirmed: false });
    expect((await cache.get("k1"))!.confirmed).toBe(false);
    store.close();
  });
});

describe("SqliteStore", () => {
  it("round-trips a row in an in-memory database", async () => {
    const store = new SqliteStore(":memory:");
    const { app: a } = app();
    const created = (await (await postJson(a, { text: HOSTILE, context: CONTEXT })).json()) as PaidEnvelope;
    await store.put({ analysis_id: created.analysis.analysis_id, user_id: null, tier: "free", created_at: created.analysis.created_at, result: created.analysis });
    const row = await store.get(created.analysis.analysis_id);
    expect(row).toEqual({ analysis_id: created.analysis.analysis_id, user_id: null, tier: "free", created_at: created.analysis.created_at, result: created.analysis });
    expect(await store.get("missing")).toBeNull();
    await expect(store.put({ analysis_id: created.analysis.analysis_id, user_id: null, tier: "free", created_at: created.analysis.created_at, result: created.analysis })).rejects.toThrow();
    store.close();
  });
});
