import { describe, expect, it } from "vitest";
import {
  analyzeDocument,
  analyzeText,
  applyContextGates,
  buildFlag,
  buildRedline,
  interpolate,
  resolveLiquidated,
  scoreCandidate,
  sortFlags,
  writeReportProse,
} from "./analyze";
import { candidateKey, type Classification, type ClassificationOutcome, type Classifier, type Decision, type Prose } from "./classify";
import { computeExposure, exposureModelFor } from "./exposure";
import type { Candidate } from "./pattern-pass";
import { PROSE_TEMPLATES } from "./prose/templates";
import { RULES, type RuleId } from "./rules";
import type { LeaseContext } from "./types";

const ctx = (over: Partial<LeaseContext> = {}): LeaseContext => ({
  state: null, city: null, lease_type: "direct", monthly_rent_cents: 240_000, deposit_cents: 480_000,
  term_months: 12, tenant_count: 2, already_signed: null, move_in_date: null, ...over,
});

const cand = (rule_id: Candidate["rule_id"], start = 0, excerpt = "x"): Candidate => ({
  rule_id, span: { start, end: start + 50, page: null }, excerpt, pattern_ids: [],
});

const classification = (rule_id: Candidate["rule_id"], over: Partial<Classification> = {}): Classification => ({
  index: 0,
  confirmed: true,
  classification: rule_id.toLowerCase(),
  headline: "Model headline",
  plain_english: "Model plain english.",
  why_it_matters: "Model why. It matters.",
  worst_case_note: "model worst case",
  one_way: false,
  has_cap: false,
  extracted_values: { days: null, multiple: null, amount_cents: null, percent: null },
  confidence: "high",
  ...over,
});

const classified = (rule_id: Candidate["rule_id"], over: Partial<Classification> = {}): ClassificationOutcome => ({
  kind: "classified", classification: decisionOf(classification(rule_id, over)),
});

/** The decision half, which is all the decision pass returns. */
const decisionOf = (c: Classification): Decision => {
  const { headline, plain_english, why_it_matters, worst_case_note, ...rest } = c;
  void headline, plain_english, why_it_matters, worst_case_note;
  return rest;
};

/** The prose half, as the prose pass returns it. */
const proseOf = (c: Classification): Prose => ({
  index: c.index, headline: c.headline, plain_english: c.plain_english, why_it_matters: c.why_it_matters, worst_case_note: c.worst_case_note,
});

const DOC = { master_lease_attached: false };

describe("exposure models", () => {
  it("every active rule has a resolvable exposure model", () => {
    for (const r of RULES) if (r.active) expect(() => exposureModelFor(r)).not.toThrow();
  });
  it("deposit rules use deposit / rent, else default 1", () => {
    const rule = RULES.find((r) => r.rule_id === "DEP_AUTO_DEDUCTION")!;
    expect(computeExposure(rule, ctx(), "").multiple_of_rent).toBe(2);
    expect(computeExposure(rule, ctx({ deposit_cents: null }), "").multiple_of_rent).toBe(1);
    expect(computeExposure(rule, ctx({ monthly_rent_cents: null }), "").amount_cents).toBeNull();
  });
  it("holdover reads the multiplier from the clause text", () => {
    const rule = RULES.find((r) => r.rule_id === "TERM_HOLDOVER_PENALTY")!;
    expect(computeExposure(rule, ctx(), "holdover rent shall be 200% of rent").multiple_of_rent).toBe(2);
    expect(computeExposure(rule, ctx(), "holdover rent is $150 per day").multiple_of_rent).toBe(1.5);
  });
  it("joint and several uses the other tenants' share of the term", () => {
    const rule = RULES.find((r) => r.rule_id === "LIAB_JOINT_SEVERAL")!;
    expect(computeExposure(rule, ctx({ tenant_count: 2 }), "").multiple_of_rent).toBe(6);
    expect(computeExposure(rule, ctx({ tenant_count: 4 }), "").multiple_of_rent).toBe(9);
  });
  it("extracted values override text and defaults", () => {
    const rule = RULES.find((r) => r.rule_id === "TERM_LIQUIDATED_STANDARD")!;
    expect(computeExposure(rule, ctx(), "", { multiple: 1.5, amount_cents: null }).multiple_of_rent).toBe(1.5);
    expect(computeExposure(rule, ctx(), "", { multiple: null, amount_cents: 120_000 }).multiple_of_rent).toBe(0.5);
  });
  it("uncapped rules report is_uncapped and score severity 5", () => {
    const f = scoreCandidate(cand("IND_COVERS_LANDLORD_NEGLIGENCE"), ctx());
    expect(f.exposure.is_uncapped).toBe(true);
    expect(f.scoring.severity).toBe(5);
    expect(f.scoring.normalized).toBe(40);
  });

  it("the duty-to-defend rule is no longer nuclear and scores as worth-fixing", () => {
    const f = scoreCandidate(cand("IND_DEFEND_UNCAPPED"), ctx());
    expect(f.nuclear).toBe(false);
    expect(f.exposure.is_uncapped).toBe(false);
    expect(f.scoring.severity).toBe(4);
    expect(f.scoring.normalized).toBe(32);
    expect(f.scoring.band).toBe("negotiate");
  });
});

describe("applyContextGates", () => {
  it("drops sublease-only rules outside a sublease", () => {
    const cs = [cand("SUB_MASTER_NOT_ATTACHED"), cand("NUC_CONFESSION_JUDGMENT", 100)];
    expect(applyContextGates(cs, ctx(), DOC).map((c) => c.rule_id)).toEqual(["NUC_CONFESSION_JUDGMENT"]);
    expect(applyContextGates(cs, ctx({ lease_type: "sublease" }), DOC).map((c) => c.rule_id)).toEqual(["SUB_MASTER_NOT_ATTACHED", "NUC_CONFESSION_JUDGMENT"]);
  });
  it("drops master-lease rules when the master lease is attached", () => {
    const cs = [cand("SUB_MASTER_NOT_ATTACHED"), cand("SUB_MASTER_LEASE_INDEMNITY", 100), cand("SUB_DEPOSIT_HELD_BY_SUBLESSOR", 200)];
    expect(applyContextGates(cs, ctx({ lease_type: "sublease" }), { master_lease_attached: true }).map((c) => c.rule_id)).toEqual(["SUB_DEPOSIT_HELD_BY_SUBLESSOR"]);
  });
  it("drops joint-and-several for a single known tenant, keeps it when unknown", () => {
    const cs = [cand("LIAB_JOINT_SEVERAL")];
    expect(applyContextGates(cs, ctx({ tenant_count: 1 }), DOC)).toHaveLength(0);
    expect(applyContextGates(cs, ctx({ tenant_count: null }), DOC)).toHaveLength(1);
    expect(applyContextGates(cs, ctx({ tenant_count: 3 }), DOC)).toHaveLength(1);
  });
  it("collapses the TERM_LIQUIDATED pair to the standard twin before classification", () => {
    const cs = [cand("TERM_LIQUIDATED_EXCESSIVE", 10), cand("TERM_LIQUIDATED_STANDARD", 10)];
    expect(applyContextGates(cs, ctx(), DOC).map((c) => c.rule_id)).toEqual(["TERM_LIQUIDATED_STANDARD"]);
  });
});

describe("resolveLiquidated", () => {
  const std = [cand("TERM_LIQUIDATED_STANDARD", 10)];
  it("promotes to excessive when the extracted fee exceeds 2× rent", () => {
    expect(resolveLiquidated(std, ctx(), () => ({ multiple: 3, amount_cents: null }))[0]!.rule_id).toBe("TERM_LIQUIDATED_EXCESSIVE");
    expect(resolveLiquidated(std, ctx(), () => ({ multiple: null, amount_cents: 600_000 }))[0]!.rule_id).toBe("TERM_LIQUIDATED_EXCESSIVE");
  });
  it("keeps standard at or under 2× rent, or with nothing extracted", () => {
    expect(resolveLiquidated(std, ctx(), () => ({ multiple: 2, amount_cents: null }))[0]!.rule_id).toBe("TERM_LIQUIDATED_STANDARD");
    expect(resolveLiquidated(std, ctx(), () => null)[0]!.rule_id).toBe("TERM_LIQUIDATED_STANDARD");
    expect(resolveLiquidated(std, ctx({ monthly_rent_cents: null }), () => ({ multiple: null, amount_cents: 600_000 }))[0]!.rule_id).toBe("TERM_LIQUIDATED_STANDARD");
  });
});

describe("redline interpolation", () => {
  it("fills {rent}, {deposit}, {state} and falls back to words when unknown", () => {
    expect(interpolate("Cap at {rent}; deposit {deposit}; in {state}.", ctx({ state: "CA" }))).toBe("Cap at $2,400; deposit $4,800; in CA.");
    expect(interpolate("Cap at {rent}; deposit {deposit}; in {state}.", ctx({ monthly_rent_cents: null, deposit_cents: null }))).toBe("Cap at one month's rent; deposit your deposit; in your state.");
  });
  it("populates post_signing_note only when already_signed is true", () => {
    const rule = RULES.find((r) => r.rule_id === "DEP_NO_RETURN_DEADLINE")!;
    expect(buildRedline(rule, ctx()).post_signing_note).toBeNull();
    expect(buildRedline(rule, ctx({ already_signed: false })).post_signing_note).toBeNull();
    expect(buildRedline(rule, ctx({ already_signed: true })).post_signing_note).toBe(rule.redline.post_signing_note);
  });
  it("IND_DEFEND_UNCAPPED fallback carries the rent figure", () => {
    const rule = RULES.find((r) => r.rule_id === "IND_DEFEND_UNCAPPED")!;
    expect(buildRedline(rule, ctx()).fallback).toBe("Cap defense costs at $2,400.");
  });
});

describe("buildFlag — pattern-only mode", () => {
  it("uses template prose, method pattern, llm_confidence null", () => {
    const f = buildFlag(cand("DISP_JURY_WAIVER"), ctx());
    expect(f.headline).toBe(PROSE_TEMPLATES.DISP_JURY_WAIVER.headline);
    expect(f.detection).toEqual({ method: "pattern", pattern_ids: [], llm_classification: null, llm_confidence: null });
    expect(f.scoring.likelihood).toBe(0.4);
    expect(f.exposure.worst_case_note).toBe("affects what you can do rather than a fixed dollar amount");
  });
});

describe("buildFlag — with classification", () => {
  it("uses model prose and worst-case note; method pattern_llm; confidence from the model", () => {
    const f = buildFlag(cand("DISP_JURY_WAIVER"), ctx(), { outcome: classified("DISP_JURY_WAIVER"), llmMode: true, prose: proseOf(classification("DISP_JURY_WAIVER")) });
    expect(f.headline).toBe("Model headline");
    expect(f.plain_english).toBe("Model plain english.");
    expect(f.why_it_matters).toBe("Model why. It matters.");
    expect(f.exposure.worst_case_note).toBe("model worst case");
    expect(f.detection).toMatchObject({ method: "pattern_llm", llm_classification: "disp_jury_waiver", llm_confidence: "high" });
  });

  it("low confidence multiplies likelihood by 0.8", () => {
    const f = buildFlag(cand("DISP_JURY_WAIVER"), ctx(), { outcome: classified("DISP_JURY_WAIVER", { confidence: "low" }), llmMode: true });
    expect(f.scoring.likelihood).toBe(0.32);
    expect(f.detection.llm_confidence).toBe("low");
  });

  it("one_way without a cap raises asymmetry to 1.5", () => {
    const base = buildFlag(cand("IND_BROAD_SCOPE"), ctx(), { outcome: classified("IND_BROAD_SCOPE", { one_way: false }), llmMode: true });
    const raised = buildFlag(cand("IND_BROAD_SCOPE"), ctx(), { outcome: classified("IND_BROAD_SCOPE", { one_way: true, has_cap: false }), llmMode: true });
    const capped = buildFlag(cand("IND_BROAD_SCOPE"), ctx(), { outcome: classified("IND_BROAD_SCOPE", { one_way: true, has_cap: true }), llmMode: true });
    expect(base.scoring.asymmetry).toBe(1.25);
    expect(raised.scoring.asymmetry).toBe(1.5);
    expect(capped.scoring.asymmetry).toBe(1.25);
    expect(raised.scoring.normalized).toBeGreaterThan(base.scoring.normalized);
  });

  it("has_cap clears is_uncapped", () => {
    const f = buildFlag(cand("IND_COVERS_LANDLORD_NEGLIGENCE"), ctx(), { outcome: classified("IND_COVERS_LANDLORD_NEGLIGENCE", { has_cap: true }), llmMode: true });
    expect(f.exposure.is_uncapped).toBe(false);
    expect(f.scoring.severity).toBe(5); // still the rule's override
  });

  it("extracted values reach exposure but the model's numbers never reach prose or scoring directly", () => {
    const f = buildFlag(cand("TERM_LIQUIDATED_STANDARD"), ctx(), {
      outcome: classified("TERM_LIQUIDATED_STANDARD", { extracted_values: { days: null, multiple: 1.5, amount_cents: null, percent: null } }),
      llmMode: true,
    });
    expect(f.exposure.multiple_of_rent).toBe(1.5);
    expect(f.exposure.amount_cents).toBe(360_000);
    expect(f.scoring.severity).toBe(3); // computed by code from the multiple
  });

  it("a fallback outcome uses template prose with llm_confidence low and the 0.8 discount", () => {
    const f = buildFlag(cand("DISP_JURY_WAIVER"), ctx(), { outcome: { kind: "fallback", reason: "leak_guard", detail: null }, llmMode: true });
    expect(f.headline).toBe(PROSE_TEMPLATES.DISP_JURY_WAIVER.headline);
    expect(f.detection).toMatchObject({ method: "pattern_llm", llm_classification: null, llm_confidence: "low" });
    expect(f.scoring.likelihood).toBe(0.32);
  });
});

describe("re-let variants score very differently", () => {
  it("the mitigated form is a fraction of the open-ended form", () => {
    const open = scoreCandidate(cand("TERM_RELET_LIABILITY"), ctx());
    const mitigated = scoreCandidate(cand("TERM_RELET_MITIGATED"), ctx());
    expect(open.exposure.multiple_of_rent).toBe(12);
    expect(open.scoring.severity).toBe(5);
    expect(mitigated.exposure.multiple_of_rent).toBe(2);
    expect(mitigated.scoring.severity).toBe(3);
    expect(mitigated.scoring.normalized).toBeLessThan(open.scoring.normalized);
    expect(mitigated.deviation.status).toBe("standard");
  });
});

describe("sortFlags", () => {
  it("orders by normalized desc, then tier asc, then span, then rule_id", () => {
    const a = scoreCandidate(cand("NUC_CONFESSION_JUDGMENT", 500), ctx());
    const b = scoreCandidate(cand("NUC_RENT_ACCELERATION", 300), ctx());
    const c = scoreCandidate(cand("IND_COVERS_LANDLORD_NEGLIGENCE", 300), ctx());
    const d = scoreCandidate(cand("ENTRY_NO_NOTICE", 0), ctx());
    expect(sortFlags([a, b, c, d]).map((f) => f.rule_id)).toEqual([
      "ENTRY_NO_NOTICE", "NUC_RENT_ACCELERATION", "IND_COVERS_LANDLORD_NEGLIGENCE", "NUC_CONFESSION_JUDGMENT",
    ]);
  });
});

const TEXT = [
  "14. INDEMNITY. Tenant shall indemnify, defend and hold Landlord harmless regardless of cause.",
  "18. JURY. Tenant waives trial by jury in any action.",
  "19. EXIT. An early termination fee of three months' rent applies if Tenant leaves early.",
].join("\n\n");

describe("analyzeText — pattern-only", () => {
  it("never reads state for scoring", () => {
    const a = analyzeText({ text: TEXT, context: ctx({ state: "CA" }), document: DOC });
    const b = analyzeText({ text: TEXT, context: ctx({ state: null }), document: DOC });
    expect(a.score).toEqual(b.score);
    expect(a.flags.map((f) => f.id)).toEqual(b.flags.map((f) => f.id));
  });
  it("keeps the standard liquidated twin with nothing extracted", () => {
    const rules = analyzeText({ text: TEXT, context: ctx(), document: DOC }).flags.map((f) => f.rule_id);
    expect(rules).toContain("TERM_LIQUIDATED_STANDARD");
    expect(rules).not.toContain("TERM_LIQUIDATED_EXCESSIVE");
  });
});

describe("analyzeDocument — with a mock classifier", () => {
  /** Answers every item as confirmed except jury waivers, and extracts a 3× fee for the buyout. */
  const classifier: Classifier & { seen: string[] } = {
    seen: [],
    async complete(_system, user) {
      const batch = JSON.parse(user) as { index: number; rule_id: string; span: string }[];
      for (const b of batch) classifier.seen.push(b.span);
      return JSON.stringify(
        batch.map((b) => {
          const isJury = b.rule_id === "DISP_JURY_WAIVER";
          const isFee = b.rule_id === "TERM_LIQUIDATED_STANDARD";
          const full = classification(b.rule_id as Candidate["rule_id"], {
            index: b.index,
            confirmed: !isJury,
            classification: isJury ? "not_applicable" : b.rule_id.toLowerCase(),
            headline: `M ${b.rule_id.slice(0, 20)}`,
            extracted_values: { days: null, multiple: isFee ? 3 : null, amount_cents: null, percent: null },
          });
          // Answer whichever pass asked; only a prose request carries `decided`.
          return "decided" in b ? proseOf(full) : decisionOf(full);
        }),
      );
    },
  };

  it("drops unconfirmed candidates and promotes the buyout on the extracted fee", async () => {
    const out = await analyzeDocument({ text: TEXT, context: ctx(), document: DOC, classifier });
    const rules = out.flags.map((f) => f.rule_id);
    expect(rules).not.toContain("DISP_JURY_WAIVER");
    expect(rules).toContain("TERM_LIQUIDATED_EXCESSIVE");
    expect(rules).not.toContain("TERM_LIQUIDATED_STANDARD");
    const fee = out.flags.find((f) => f.rule_id === "TERM_LIQUIDATED_EXCESSIVE")!;
    expect(fee.nuclear).toBe(true);
    expect(fee.exposure.multiple_of_rent).toBe(3);
    expect(fee.scoring.severity).toBe(3);
    expect(out.score.nuclear_floor).toBeGreaterThanOrEqual(76);
    for (const f of out.flags) {
      expect(f.detection.method).toBe("pattern_llm");
      // Not paid for yet, so every flag still reads in the rule's own words.
      expect(f.headline).toBe(PROSE_TEMPLATES[f.rule_id as RuleId].headline);
    }
  });

  it("the prose pass replaces the wording and moves no number", async () => {
    const common = { text: TEXT, context: ctx(), document: DOC };
    const free = await analyzeDocument({ ...common, classifier });
    const paid = await writeReportProse({ ...common, classifications: free.classifications, classifier });

    expect(paid.score).toEqual(free.score);
    expect(paid.flags.map((f) => f.rule_id)).toEqual(free.flags.map((f) => f.rule_id));
    for (const f of paid.flags) expect(f.headline.startsWith("M ")).toBe(true);
  });

  it("sends the model spans, never the whole document", async () => {
    classifier.seen.length = 0;
    await analyzeDocument({ text: TEXT, context: ctx(), document: DOC, classifier });
    expect(classifier.seen.length).toBeGreaterThan(0);
    for (const span of classifier.seen) {
      expect(span.length).toBeLessThan(TEXT.length);
      expect(TEXT).toContain(span);
    }
  });

  it("a classifier that always fails still yields a complete analysis on templates", async () => {
    const dead: Classifier = { async complete() { throw new Error("down"); } };
    const out = await analyzeDocument({ text: TEXT, context: ctx(), document: DOC, classifier: dead });
    expect(out.flags.length).toBeGreaterThan(0);
    for (const f of out.flags) {
      expect(f.detection.llm_confidence).toBe("low");
      expect(f.headline).toBe(PROSE_TEMPLATES[f.rule_id as keyof typeof PROSE_TEMPLATES].headline);
    }
  });
});
