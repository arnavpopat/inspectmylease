/**
 * What an anonymous viewer receives, end to end through the API.
 *
 * The rules under test: nothing that explains a clause reaches an
 * anonymous body; a clean lease is free in full with nothing to sell; and a
 * document we could not read is an extraction problem rather than either a
 * clean verdict or a paywall.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { countByLevel, createMockClassifier, isGated, teaserFor, type AnalysisResult, type AnonResult } from "@inspectmylease/engine";
import { buildPdf } from "../../engine/test/builders";
import { REPORT_PRICE_CENTS } from "../../lib/pricing";
import { createApp, type AnalyzeEnvelope, type ApiError } from "../src/app";
import { MemoryStore } from "../src/store";
import { SqliteStore } from "../src/sqlite-store";

const fixture = (n: string): string => readFileSync(new URL(`../../engine/test/fixtures/${n}.txt`, import.meta.url), "utf8");
const HOSTILE = fixture("hostile-lease");
const CLEAN = fixture("clean-lease");
const BASE = "http://test.local";
const CONTEXT = { lease_type: "direct", monthly_rent_cents: 240000 };

function app(over: Partial<Parameters<typeof createApp>[0]> = {}) {
  const store = new MemoryStore();
  return { app: createApp({ store, classifier: createMockClassifier(), ...over }), store };
}
const post = (a: ReturnType<typeof createApp>, body: unknown, ip = "8.8.8.8") =>
  a.fetch(new Request(`${BASE}/api/analyze`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), { ip });
const analyze = async (a: ReturnType<typeof createApp>, text: string, ip?: string): Promise<AnalyzeEnvelope> =>
  (await (await post(a, { text, context: CONTEXT }, ip)).json()) as AnalyzeEnvelope;

describe("a flagged lease, seen anonymously", () => {
  it("keeps the meter and the verdict, counts the findings, and offers the purchase", async () => {
    const { app: a } = app();
    const body = await analyze(a, HOSTILE);
    const anon = body.analysis as AnonResult;
    expect(isGated(anon)).toBe(true);
    expect(anon.score.overall).toBeGreaterThan(0);
    expect(anon.score.band).toBeTruthy();
    expect(anon.summary.verdict_line.length).toBeGreaterThan(20);
    expect(anon.finding_count).toBeGreaterThan(0);
    expect(anon.level_counts.nuclear).toBeGreaterThan(0);
    expect(Object.values(anon.level_counts).reduce((x, y) => x + y, 0)).toBe(anon.finding_count);
    expect(body.meta.purchasable).toBe(true);
    expect(body.meta.price_cents).toBe(REPORT_PRICE_CENTS);
  });

  it("no finding reaches the wire, in any form, at any depth", async () => {
    const { app: a, store } = app();
    const body = await analyze(a, HOSTILE);
    const wire = JSON.stringify(body);

    for (const field of ["flags", "headline", "teaser", "excerpt", "plain_english", "why_it_matters", "exposure", "deviation", "redline", "missing", "negotiation_email", "worst_case_note", "norm_note", "suggested_language", "post_signing_note", "top_three"]) {
      expect(wire, field).not.toContain(`"${field}"`);
    }

    // And no VALUE from the full result survives, which is the thing that matters.
    const stored = (await store.get((body.analysis as AnonResult).analysis_id))!.result;
    for (const f of stored.flags) {
      expect(wire, f.rule_id).not.toContain(f.headline);
      expect(wire, f.rule_id).not.toContain(f.rule_id);
      expect(wire, f.rule_id).not.toContain(teaserFor(f.rule_id));
      expect(wire, f.rule_id).not.toContain(f.excerpt.slice(0, 40));
      expect(wire, f.rule_id).not.toContain(f.plain_english);
      expect(wire, f.rule_id).not.toContain(f.why_it_matters);
      expect(wire, f.rule_id).not.toContain(f.redline.ask);
      expect(wire, f.rule_id).not.toContain(f.deviation.norm_note);
      expect(wire, f.rule_id).not.toContain(f.exposure.worst_case_note);
    }
    expect(wire).not.toContain(stored.summary.negotiation_email.slice(0, 40));
  });

  it("the counts match what the report would show, so the reader pays for the number they saw", async () => {
    const { app: a, store } = app();
    const body = await analyze(a, HOSTILE);
    const anon = body.analysis as AnonResult;
    const stored = (await store.get(anon.analysis_id))!.result;
    expect(anon.level_counts).toEqual(countByLevel(stored.flags));
    expect(anon.finding_count).toBe(new Set(stored.flags.map((f) => f.rule_id)).size);
  });

  it("the same gating applies when the result is fetched again later", async () => {
    const { app: a } = app();
    const created = (await analyze(a, HOSTILE)).analysis as AnonResult;
    const again = (await (await a.fetch(new Request(`${BASE}/r/${created.analysis_id}`))).json()) as AnalyzeEnvelope;
    expect(isGated(again.analysis)).toBe(true);
    expect(JSON.stringify(again.analysis)).not.toContain("plain_english");
  });
});

describe("a clean lease is free, in full", () => {
  it("takes the free path end to end, with nothing to sell", async () => {
    const { app: a } = app();
    const body = await analyze(a, CLEAN);
    const result = body.analysis as AnalysisResult;

    expect(isGated(body.analysis)).toBe(false);
    expect(result.flags).toEqual([]);
    expect(result.summary.negotiation_email).toBeTruthy(); // nothing withheld
    expect(result.missing).toEqual([]);
    // Nothing is offered for sale on this screen.
    expect(body.meta.purchasable).toBe(false);
  });

  it("the anonymous view and the paid view of a clean lease are the same bytes", async () => {
    const anon = await analyze(app().app, CLEAN);
    const paid = await analyze(app({ tierFor: () => "paid" }).app, CLEAN, "8.8.8.7");
    const strip = (e: AnalyzeEnvelope): string =>
      JSON.stringify(e.analysis).replace(/"analysis_id":"[^"]+"/, "").replace(/"created_at":"[^"]+"/, "");
    expect(strip(anon)).toBe(strip(paid));
  });

  it("stays free when fetched again at its permanent link", async () => {
    const { app: a } = app();
    const created = await analyze(a, CLEAN);
    const again = (await (await a.fetch(new Request(`${BASE}/r/${(created.analysis as AnalysisResult).analysis_id}`))).json()) as AnalyzeEnvelope;
    expect(isGated(again.analysis)).toBe(false);
    expect(again.meta.purchasable).toBe(false);
  });
});

describe("a document we could not read is never a verdict and never a paywall", () => {
  /**
   * A PDF that extracts cleanly enough to avoid the scanned-document error,
   * but where most pages carried no text layer at all, so confidence lands
   * well below the clean threshold. The text it does carry is bland, so the
   * rules find nothing: a lease that is empty because it was half-read.
   */
  const bland = ["This page describes the parties and the location of the property in ordinary terms.", "Nothing on this page changes what either side has agreed to do."];
  const faint = buildPdf([
    { text: bland },
    { image: true },
    { image: true },
    { text: bland },
    { image: true },
    { image: true },
  ]);

  it("returns the named extraction error, not the clean verdict", async () => {
    const { app: a, store } = app();
    const res = await post(a, { file_base64: Buffer.from(faint).toString("base64"), filename: "scan.pdf", context: CONTEXT });
    expect(res.status).toBe(422);
    const body = (await res.json()) as ApiError;
    expect(body.error.code).toBe("unreadable_document");
    expect(body.error.message).toMatch(/couldn't read enough/);
    expect(body.error.hint).toBeTruthy();
    // Nothing that looks like a verdict, and nothing offered for sale.
    expect(JSON.stringify(body)).not.toMatch(/looks normal|score|purchasable/);
    // And nothing was stored, so there is no link to come back to.
    expect(store.rows.size).toBe(0);
  });

  it("the same document is refused through the streaming path too", async () => {
    const { app: a } = app();
    const res = await a.fetch(
      new Request(`${BASE}/api/analyze?stream=1`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ file_base64: Buffer.from(faint).toString("base64"), filename: "scan.pdf", context: CONTEXT }),
      }),
      { ip: "8.8.8.6" },
    );
    const text = await res.text();
    expect(text).toContain("unreadable_document");
    expect(text).not.toContain("event: result");
  });
});

describe("a lease with no findings but a real absence is not clean", () => {
  it("follows the normal paywall path", async () => {
    // The missing-clause stage is not built, so the API cannot produce this
    // case yet. Exercise the store-and-gate path directly instead.
    const { app: a } = app();
    const created = await analyze(a, CLEAN);
    const clean = created.analysis as AnalysisResult;
    expect(clean.flags).toEqual([]);

    const store = new SqliteStore(":memory:");
    const withAbsence: AnalysisResult = {
      ...clean,
      missing: [
        {
          rule_id: "MISS_DEPOSIT_RETURN_WINDOW",
          category: "deposit",
          expected: "A deadline for returning your deposit",
          why_it_matters: "Without a date there is no point at which a slow return becomes a broken promise.",
          norm_note: null,
          risk_points: 10,
          ask: "Ask for a written return deadline with an itemized statement.",
        },
      ],
    };
    await store.put({ analysis_id: withAbsence.analysis_id, user_id: null, tier: "free", created_at: withAbsence.created_at, result: withAbsence });

    const b = createApp({ store, classifier: null });
    const res = (await (await b.fetch(new Request(`${BASE}/r/${withAbsence.analysis_id}`))).json()) as AnalyzeEnvelope;
    expect(isGated(res.analysis)).toBe(true);
    expect(res.meta.purchasable).toBe(true);
    expect(JSON.stringify(res.analysis)).not.toContain("MISS_DEPOSIT_RETURN_WINDOW");
    store.close();
  });
});
