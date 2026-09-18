import { describe, expect, it } from "vitest";
import { analyzeText } from "./analyze";
import { LEAK_PATTERN } from "./classify";
import { UUID_V7, uuidv7 } from "./ids";
import { assembleResult, biggestDollarRisk, negotiationEmail, reliabilityWarning, verdictLine } from "./result";
import { DISCLAIMER } from "./types";
import type { DocumentMeta, LeaseContext, ScoreResult } from "./types";

const ctx = (over: Partial<LeaseContext> = {}): LeaseContext => ({
  state: null, city: null, lease_type: "direct", monthly_rent_cents: 240_000, deposit_cents: 480_000,
  term_months: 12, tenant_count: 2, already_signed: null, move_in_date: null, ...over,
});
const doc = (over: Partial<DocumentMeta> = {}): DocumentMeta => ({
  page_count: 1, word_count: 100, extraction_method: "pasted_text", extraction_confidence: 1, truncated: false, master_lease_attached: false, ...over,
});
const score = (over: Partial<ScoreResult> = {}): ScoreResult => ({
  overall: 0, band: "standard", aggregate_component: 0, nuclear_floor: 0, missing_component: 0,
  category_scores: {} as ScoreResult["category_scores"], total_exposure_cents: null,
  flag_counts: { tier1: 0, tier2: 0, tier3: 0, tier4: 0, nuclear: 0 }, ...over,
});

describe("uuidv7", () => {
  it("produces version-7 ids that sort by time", () => {
    const a = uuidv7({ now: () => 1_000_000, random: () => new Uint8Array(10).fill(0xff) });
    const b = uuidv7({ now: () => 2_000_000, random: () => new Uint8Array(10) });
    expect(a).toMatch(UUID_V7);
    expect(b).toMatch(UUID_V7);
    expect(a < b).toBe(true);
    expect(uuidv7()).toMatch(UUID_V7);
    expect(uuidv7()).not.toBe(uuidv7());
  });
});

describe("summary pieces", () => {
  it("verdict lines cover every band, both before and after signing, and stay clean", () => {
    for (const band of ["standard", "negotiate", "significant", "lawyer"] as const) {
      for (const already_signed of [null, false, true]) {
        for (const nuclear of [0, 1]) {
          const line = verdictLine(score({ band, flag_counts: { tier1: 0, tier2: 0, tier3: 0, tier4: 0, nuclear } }), ctx({ already_signed }));
          expect(line.length).toBeGreaterThan(20);
          expect(LEAK_PATTERN.test(line)).toBe(false);
          if (already_signed === true) expect(line).not.toContain("before you sign");
        }
      }
    }
  });

  it("biggest dollar risk prefers the largest amount, then an uncapped flag, then null", () => {
    const text = "14. Tenant shall indemnify, defend and hold Landlord harmless regardless of cause.\n\n20. Each Tenant is jointly and severally liable.";
    const { flags } = analyzeText({ text, context: ctx(), document: { master_lease_attached: false } });
    const joint = flags.find((f) => f.rule_id === "LIAB_JOINT_SEVERAL")!;
    expect(biggestDollarRisk(flags)).toBe(joint.id);
    const uncappedOnly = flags.filter((f) => f.exposure.is_uncapped);
    expect(biggestDollarRisk(uncappedOnly)).toBe(uncappedOnly[0]!.id);
    expect(biggestDollarRisk([])).toBeNull();
  });

  it("reliability warnings follow the OCR rule and note truncation and unreadable PDF pages", () => {
    expect(reliabilityWarning(doc())).toBeNull();
    expect(reliabilityWarning(doc({ extraction_method: "ocr", extraction_confidence: 0.7 }))).toMatch(/scanned/);
    expect(reliabilityWarning(doc({ extraction_method: "ocr", extraction_confidence: 0.9 }))).toBeNull();
    expect(reliabilityWarning(doc({ extraction_method: "native_pdf", extraction_confidence: 0.5 }))).toMatch(/no readable text/);
    expect(reliabilityWarning(doc({ truncated: true }))).toMatch(/longer than we can process/);
  });

  it("negotiation email lists distinct asks from the top flags, capped at five", () => {
    const text = [
      "3. A late fee of $75 plus $15 per day applies.",
      "4. A non-refundable security deposit is required.",
      "7. Landlord may enter the premises at any time without notice.",
      "14. Tenant shall indemnify, defend and hold Landlord harmless regardless of cause.",
      "18. Tenant waives trial by jury. Any dispute shall be resolved by binding arbitration.",
      "31. Tenant hereby confesses judgment.",
    ].join("\n\n");
    const { flags } = analyzeText({ text, context: ctx(), document: { master_lease_attached: false } });
    expect(flags.length).toBeGreaterThan(5);
    const email = negotiationEmail(flags, ctx());
    expect(email.startsWith("Hi — before signing")).toBe(true);
    expect(email).toContain("1. ");
    expect(email).toContain("5. ");
    expect(email).not.toContain("6. ");
    expect(email).toContain(flags[0]!.redline.ask);
    expect(LEAK_PATTERN.test(email)).toBe(false);
    expect(negotiationEmail(flags, ctx({ already_signed: true })).startsWith("Hi — now that")).toBe(true);
    expect(negotiationEmail([], ctx())).toMatch(/comfortable with the terms/);
  });
});

describe("assembleResult", () => {
  it("produces a complete AnalysisResult with injectable id and clock", () => {
    const text = "31. Tenant hereby confesses judgment against Tenant.";
    const { flags, score: s } = analyzeText({ text, context: ctx(), document: { master_lease_attached: false } });
    const result = assembleResult({
      context: ctx(), document: doc(), flags, missing: [], score: s,
      ids: { now: () => Date.UTC(2026, 8, 15, 18, 22, 4), random: () => new Uint8Array(10) },
    });
    expect(result.schema_version).toBe("1.2.0");
    expect(result.summary.lease_kind_warning).toBeNull();
    expect(result.analysis_id).toMatch(UUID_V7);
    expect(result.created_at).toBe("2026-09-15T18:22:04.000Z");
    expect(result.disclaimer).toBe(DISCLAIMER);
    expect(result.summary.top_three).toEqual([flags[0]!.id]);
    expect(result.summary.verdict_line).toMatch(/severe enough/);
    expect(result.score).toEqual(s);
    expect(Object.keys(result).sort()).toEqual(["analysis_id", "created_at", "disclaimer", "document", "flags", "input", "missing", "schema_version", "score", "summary"]);
  });
});
