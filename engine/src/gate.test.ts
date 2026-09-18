import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { analyzeText } from "./analyze";
import { LEAK_PATTERN } from "./classify";
import {
  CLEAN_MIN_CONFIDENCE,
  MISSING_CLEAN_THRESHOLD,
  gateResult,
  isCleanResult,
  isGated,
  isUnreliableEmptyResult,
  teaserFor,
  flagLevel,
  distinctByRule,
  countByLevel,
  CHECKS_RUN,
  type AnonResult,
} from "./gate";
import { assembleResult } from "./result";
import { RULES } from "./rules";
import type { AnalysisResult, DocumentMeta, LeaseContext, MissingClause } from "./types";

const ctx: LeaseContext = {
  state: null, city: null, lease_type: "direct", monthly_rent_cents: 240_000, deposit_cents: 480_000,
  term_months: 12, tenant_count: 2, already_signed: null, move_in_date: null,
};
const doc = (over: Partial<DocumentMeta> = {}): DocumentMeta => ({
  page_count: 4, word_count: 900, extraction_method: "pasted_text", extraction_confidence: 1,
  truncated: false, master_lease_attached: false, ...over,
});
const fixture = (n: string): string => readFileSync(new URL(`../test/fixtures/${n}.txt`, import.meta.url), "utf8");

function resultFor(text: string, document: DocumentMeta = doc(), missing: MissingClause[] = []): AnalysisResult {
  const { flags, score } = analyzeText({ text, context: ctx, document: { master_lease_attached: false } });
  return assembleResult({ context: ctx, document, flags, missing, score });
}
const missingItem = (risk_points: number): MissingClause => ({
  rule_id: "MISS_DEPOSIT_RETURN_WINDOW", category: "deposit", expected: "A deadline for returning your deposit",
  why_it_matters: "Without a date there is no point at which a slow return becomes a broken promise.",
  norm_note: null, risk_points, ask: "Ask for a written return deadline.",
});

// A lease with findings, used for every gated assertion.
const FLAGGED = resultFor(fixture("hostile-lease"));
const CLEAN = resultFor(fixture("clean-lease"));

// Teasers are authored, validated copy that nothing currently renders: the
// anonymous view shows no finding at all. They are kept because they are the
// one sentence that can safely describe a rule to someone who has not paid,
// and these tests keep them honest until something shows them again.
describe("teasers", () => {
  it("every rule has one, and it is a plain sentence with no number and no quote", () => {
    for (const r of RULES) {
      expect(r.teaser, r.rule_id).toBeTruthy();
      expect(r.teaser.length, r.rule_id).toBeGreaterThan(30);
      expect(r.teaser.length, r.rule_id).toBeLessThanOrEqual(120);
      expect(r.teaser, r.rule_id).toMatch(/\.$/);
      expect(/\d/.test(r.teaser), `${r.rule_id} contains a number`).toBe(false);
      expect(r.teaser.includes('"'), `${r.rule_id} quotes something`).toBe(false);
    }
  });

  it("passes the leak guard, like every other piece of static copy", () => {
    for (const r of RULES) expect(LEAK_PATTERN.test(r.teaser), `${r.rule_id}: ${r.teaser}`).toBe(false);
  });

  it("is a separate field, never a shortened plain_english", () => {
    const templates = readFileSync(new URL("./prose/templates.ts", import.meta.url), "utf8");
    for (const r of RULES) expect(templates.includes(r.teaser), r.rule_id).toBe(false);
    // Nothing truncates or paraphrases prose at runtime to build one. The
    // gate never names a prose field, and the one place it shortens anything
    // shortens a list of findings, not a sentence.
    const gate = readFileSync(new URL("./gate.ts", import.meta.url), "utf8");
    expect(gate).not.toMatch(/plain_english|why_it_matters|negotiation_email|substring|\.slice\(|\.trim\(|\.replace\(/);
  });

  it("is byte-identical for a rule however the clause is worded", () => {
    // Two leases that fire the one-way indemnity rule with different wording.
    // The teaser is a property of the rule, not of the clause, so it is the
    // same string in both, character for character.
    const one = "14. INDEMNITY. Tenant shall indemnify and hold Landlord harmless from claims arising from Tenant's use of the premises.";
    const two = "22. HOLD HARMLESS. Resident agrees to indemnify Owner against any loss connected to the apartment, and this obligation is ongoing.";
    const ruleOf = (text: string): string => resultFor(text).flags.find((f) => f.rule_id === "IND_ONE_WAY")!.rule_id;
    expect(teaserFor(ruleOf(one))).toBe(teaserFor(ruleOf(two)));
    expect(teaserFor("IND_ONE_WAY")).toBe(RULES.find((r) => r.rule_id === "IND_ONE_WAY")!.teaser);
  });
});

describe("gateResult — paid", () => {
  it("returns the result untouched", () => {
    expect(gateResult(FLAGGED, "paid")).toBe(FLAGGED);
    expect(isGated(gateResult(FLAGGED, "paid"))).toBe(false);
  });
});

describe("gateResult — anon, flagged lease", () => {
  const gated = gateResult(FLAGGED, "anon") as AnonResult;

  it("keeps the meter, the band and the verdict line", () => {
    expect(isGated(gated)).toBe(true);
    expect(gated.score.overall).toBe(FLAGGED.score.overall);
    expect(gated.score.band).toBe(FLAGGED.score.band);
    expect(gated.score.flag_counts).toEqual(FLAGGED.score.flag_counts);
    expect(gated.summary.verdict_line).toBe(FLAGGED.summary.verdict_line);
    expect(gated.analysis_id).toBe(FLAGGED.analysis_id);
    expect(gated.disclaimer).toBe(FLAGGED.disclaimer);
  });

  it("carries no finding at all: not a headline, not a category, not a teaser", () => {
    const body = JSON.stringify(gated);
    for (const f of FLAGGED.flags) {
      expect(body, f.rule_id).not.toContain(f.headline);
      expect(body, f.rule_id).not.toContain(f.rule_id);
      expect(body, f.rule_id).not.toContain(teaserFor(f.rule_id));
      expect(body, f.rule_id).not.toContain(f.excerpt.slice(0, 40));
      expect(body, f.rule_id).not.toContain(f.plain_english);
    }
    expect(body).not.toContain(FLAGGED.summary.negotiation_email.slice(0, 40));
    // And no field that could hold one.
    for (const field of ["flags", "headline", "teaser", "excerpt", "plain_english", "why_it_matters", "exposure", "deviation", "redline", "missing", "negotiation_email", "top_three"]) {
      expect(body, field).not.toContain(`"${field}"`);
    }
  });

  it("says how many findings there are, and how bad, and nothing else", () => {
    const rules = new Set(FLAGGED.flags.map((f) => f.rule_id));
    expect(gated.finding_count).toBe(rules.size);
    expect(gated.finding_count).toBeGreaterThan(0);
    const summed = Object.values(gated.level_counts).reduce((a, b) => a + b, 0);
    expect(summed).toBe(gated.finding_count);
  });

  it("sorts findings into the same severities the paid report shows", () => {
    const expected = countByLevel(FLAGGED.flags);
    expect(gated.level_counts).toEqual(expected);
    // The fixture has findings at more than one severity, so this would catch
    // a tally that collapsed them.
    expect(gated.level_counts.nuclear).toBeGreaterThan(0);
    expect(Object.values(gated.level_counts).filter((n) => n > 0).length).toBeGreaterThan(1);
  });

  it("counts each kind of problem once, however often the lease repeats it", () => {
    // A lease that says the same thing twice, the way a lease and its
    // addendum do. The free count and the paid report must agree, or the
    // reader pays for a different number than the one they were shown.
    const twice = resultFor(
      "14. INDEMNITY. Tenant shall indemnify and hold Landlord harmless from any claims arising from Tenant's use of the premises.\n\n" +
        "ADDENDUM C. HOLD HARMLESS. Resident shall indemnify and hold Owner harmless from any claims connected to the apartment.",
    );
    const repeated = twice.flags.filter((f) => f.rule_id === twice.flags[0]!.rule_id);
    expect(repeated.length, "the fixture must actually repeat a rule").toBeGreaterThan(1);
    const g = gateResult(twice, "anon") as AnonResult;
    expect(twice.flags.length).toBeGreaterThan(g.finding_count);
    expect(g.finding_count).toBe(distinctByRule(twice.flags).length);
  });

  it("reports how many kinds of clause were checked, so the count reads against something", () => {
    expect(gated.checks_run).toBe(CHECKS_RUN);
    expect(gated.checks_run).toBeGreaterThan(gated.finding_count);
  });
});

describe("isCleanResult", () => {
  it("is true for a lease with nothing serious, read reliably", () => {
    expect(CLEAN.flags).toHaveLength(0);
    expect(isCleanResult(CLEAN)).toBe(true);
  });

  it("is false when a serious or nuclear finding is present", () => {
    expect(isCleanResult(FLAGGED)).toBe(false);
    const oneNuclear = resultFor(fixture("one-nuclear"));
    expect(isCleanResult(oneNuclear)).toBe(false);
  });

  it("is false when the lease is missing a protective clause that matters", () => {
    expect(isCleanResult(resultFor(fixture("clean-lease"), doc(), [missingItem(MISSING_CLEAN_THRESHOLD)]))).toBe(false);
    expect(isCleanResult(resultFor(fixture("clean-lease"), doc(), [missingItem(12)]))).toBe(false);
    // A trivial absence does not spoil it.
    expect(isCleanResult(resultFor(fixture("clean-lease"), doc(), [missingItem(MISSING_CLEAN_THRESHOLD - 1)]))).toBe(true);
  });

  it("is false when the document was not read reliably", () => {
    expect(isCleanResult(resultFor(fixture("clean-lease"), doc({ extraction_confidence: CLEAN_MIN_CONFIDENCE - 0.01 })))).toBe(false);
    expect(isCleanResult(resultFor(fixture("clean-lease"), doc({ extraction_confidence: CLEAN_MIN_CONFIDENCE })))).toBe(true);
  });

  it("the thresholds are named constants, not inline numbers", () => {
    const src = readFileSync(new URL("./gate.ts", import.meta.url), "utf8");
    const body = src.slice(src.indexOf("export function isCleanResult"));
    expect(body).toContain("MISSING_CLEAN_THRESHOLD");
    expect(body).toContain("CLEAN_MIN_CONFIDENCE");
    expect(body.slice(0, body.indexOf("}"))).not.toMatch(/0\.9|>= 6/);
  });
});

describe("a clean lease is free, in full", () => {
  it("the anonymous viewer gets the whole result, with nothing withheld", () => {
    const gated = gateResult(CLEAN, "anon");
    expect(isGated(gated)).toBe(false);
    expect(gated).toBe(CLEAN);
    expect(gateResult(CLEAN, "anon")).toEqual(gateResult(CLEAN, "paid"));
  });
});

describe("an unread document is never a clean verdict", () => {
  it("zero findings plus low confidence is an extraction problem, not a clean lease", () => {
    const unread = resultFor(fixture("clean-lease"), doc({ extraction_method: "ocr", extraction_confidence: 0.7 }));
    expect(unread.flags).toHaveLength(0);
    expect(isUnreliableEmptyResult(unread)).toBe(true);
    expect(isCleanResult(unread)).toBe(false);
  });

  it("does not fire when the document was read well, or when findings exist", () => {
    expect(isUnreliableEmptyResult(CLEAN)).toBe(false);
    expect(isUnreliableEmptyResult(resultFor(fixture("hostile-lease"), doc({ extraction_confidence: 0.5 })))).toBe(false);
  });
});
