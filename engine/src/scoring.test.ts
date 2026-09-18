import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  CATEGORIES,
  bandFor,
  combine,
  computeScoring,
  effectiveLikelihood,
  rollup,
  severityFor,
  severityFromMultiple,
  totalExposureCents,
  type RollupFlag,
  type RollupMissing,
} from "./scoring";
import type { Category, Tier } from "./types";

// ---------------------------------------------------------------------------
// §5.1 Severity
// ---------------------------------------------------------------------------

describe("severityFromMultiple (§5.1)", () => {
  it("maps the table, with boundaries at 0.5, 1.5, 4 and 9", () => {
    expect(severityFromMultiple(0)).toBe(1);
    expect(severityFromMultiple(0.49)).toBe(1);
    expect(severityFromMultiple(0.5)).toBe(2);
    expect(severityFromMultiple(1.49)).toBe(2);
    expect(severityFromMultiple(1.5)).toBe(3);
    expect(severityFromMultiple(3.99)).toBe(3);
    expect(severityFromMultiple(4)).toBe(4);
    expect(severityFromMultiple(9)).toBe(4);
    expect(severityFromMultiple(9.01)).toBe(5);
    expect(severityFromMultiple(1000)).toBe(5);
  });

  it("is monotone non-decreasing in the multiple", () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 50, noNaN: true }), fc.double({ min: 0, max: 50, noNaN: true }), (a, b) => {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        expect(severityFromMultiple(lo)).toBeLessThanOrEqual(severityFromMultiple(hi));
      }),
    );
  });

  it("rejects NaN", () => {
    expect(() => severityFromMultiple(Number.NaN)).toThrow(RangeError);
  });
});

describe("severityFor", () => {
  it("uncapped forces 5 regardless of multiple or override", () => {
    expect(severityFor({ multiple_of_rent: 0.1, is_uncapped: true }, 1)).toBe(5);
    expect(severityFor({ multiple_of_rent: null, is_uncapped: true }, null)).toBe(5);
  });
  it("uses the table when a multiple is present, even with an override", () => {
    expect(severityFor({ multiple_of_rent: 2, is_uncapped: false }, 5)).toBe(3);
  });
  it("uses sev_override for non-monetary exposure", () => {
    expect(severityFor({ multiple_of_rent: null, is_uncapped: false }, 4)).toBe(4);
  });
  it("throws when there is no way to compute severity", () => {
    expect(() => severityFor({ multiple_of_rent: null, is_uncapped: false }, null)).toThrow();
  });
});

// ---------------------------------------------------------------------------
// §5.2 / §3.5 Likelihood
// ---------------------------------------------------------------------------

describe("effectiveLikelihood", () => {
  it("passes through unless confidence is low", () => {
    expect(effectiveLikelihood(0.4, null)).toBe(0.4);
    expect(effectiveLikelihood(0.4, "high")).toBe(0.4);
    expect(effectiveLikelihood(0.4, "medium")).toBe(0.4);
  });
  it("multiplies by 0.8 on low confidence, without float noise", () => {
    expect(effectiveLikelihood(0.4, "low")).toBe(0.32);
    expect(effectiveLikelihood(1.0, "low")).toBe(0.8);
  });
});

// ---------------------------------------------------------------------------
// §5.4 Normalization
// ---------------------------------------------------------------------------

describe("computeScoring (§5.4)", () => {
  it("reproduces the SCHEMA.md example: sev 5, lik 0.4, asym 1.5 → raw 0.6, normalized 40, negotiate", () => {
    expect(computeScoring({ severity: 5, likelihood: 0.4, asymmetry: 1.5 })).toEqual({
      severity: 5,
      likelihood: 0.4,
      asymmetry: 1.5,
      raw: 0.6,
      normalized: 40,
      band: "negotiate",
    });
  });

  it("hits 100 at the theoretical max and 3 at the theoretical min", () => {
    expect(computeScoring({ severity: 5, likelihood: 1.0, asymmetry: 1.5 }).normalized).toBe(100);
    expect(computeScoring({ severity: 1, likelihood: 0.2, asymmetry: 1.0 }).normalized).toBe(3);
  });

  it("has no enforceability term: exactly six fields", () => {
    const s = computeScoring({ severity: 3, likelihood: 0.6, asymmetry: 1.25 });
    expect(Object.keys(s).sort()).toEqual(["asymmetry", "band", "likelihood", "normalized", "raw", "severity"]);
    expect(s.raw).toBeCloseTo((3 / 5) * 0.6 * 1.25, 10);
  });

  it("normalized is an integer in [0, 100] and band matches it", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(1, 2, 3, 4, 5),
        fc.double({ min: 0.2, max: 1.0, noNaN: true }),
        fc.constantFrom(1.0, 1.25, 1.5),
        (severity, likelihood, asymmetry) => {
          const s = computeScoring({ severity, likelihood, asymmetry });
          expect(Number.isInteger(s.normalized)).toBe(true);
          expect(s.normalized).toBeGreaterThanOrEqual(0);
          expect(s.normalized).toBeLessThanOrEqual(100);
          expect(s.band).toBe(bandFor(s.normalized));
        },
      ),
    );
  });
});

describe("bandFor", () => {
  it("uses the §5.4 thresholds", () => {
    expect(bandFor(0)).toBe("standard");
    expect(bandFor(30)).toBe("standard");
    expect(bandFor(31)).toBe("negotiate");
    expect(bandFor(55)).toBe("negotiate");
    expect(bandFor(56)).toBe("significant");
    expect(bandFor(75)).toBe("significant");
    expect(bandFor(76)).toBe("lawyer");
    expect(bandFor(100)).toBe("lawyer");
  });
});

// ---------------------------------------------------------------------------
// §5.5 Rollup — arbitraries
// ---------------------------------------------------------------------------

const tierArb = fc.constantFrom<Tier>(1, 2, 3, 4);
const categoryArb = fc.constantFrom<Category>(...CATEGORIES);
const spanArb = fc
  .tuple(fc.nat({ max: 50_000 }), fc.integer({ min: 1, max: 1_200 }))
  .map(([start, len]) => ({ start, end: start + len }));

const ruleIdArb = fc.constantFrom("R_A", "R_B", "R_C", "R_D", "R_E", "R_F", "R_G", "R_H");
const flagArb = (opts: { nuclear?: boolean } = {}): fc.Arbitrary<RollupFlag> =>
  fc.record({
    rule_id: ruleIdArb,
    deviation: fc.record({ status: fc.constantFrom("standard", "uncommon", "aggressive", "rare") }),
    tier: tierArb,
    nuclear: opts.nuclear === undefined ? fc.boolean() : fc.constant(opts.nuclear),
    category: categoryArb,
    span: spanArb,
    scoring: fc.record({ normalized: fc.integer({ min: 0, max: 100 }) }),
    exposure: fc.record({ amount_cents: fc.option(fc.integer({ min: 0, max: 50_000_00 }), { nil: null }) }),
  });

const missingArb: fc.Arbitrary<RollupMissing> = fc.record({
  category: categoryArb,
  risk_points: fc.integer({ min: 3, max: 12 }),
});

const flagsArb = fc.array(flagArb(), { maxLength: 30 });
const missingsArb = fc.array(missingArb, { maxLength: 12 });

let seq = 0;
const flag = (over: Partial<RollupFlag> & { normalized?: number } = {}): RollupFlag => ({
  rule_id: `RULE_${seq++}`,
  deviation: { status: "aggressive" },
  tier: 2,
  nuclear: false,
  category: "fees",
  span: { start: 0, end: 10 },
  scoring: { normalized: over.normalized ?? 40 },
  exposure: { amount_cents: null },
  ...over,
});

// ---------------------------------------------------------------------------
// §5.5 Rollup — properties
// ---------------------------------------------------------------------------

describe("rollup (§5.5) — properties", () => {
  it("monotonic: adding a flag never lowers overall or any category score", () => {
    fc.assert(
      fc.property(flagsArb, flagArb(), missingsArb, (flags, extra, missing) => {
        const before = rollup(flags, missing);
        const after = rollup([...flags, extra], missing);
        expect(after.overall).toBeGreaterThanOrEqual(before.overall);
        for (const c of CATEGORIES) {
          expect(after.category_scores[c]).toBeGreaterThanOrEqual(before.category_scores[c]);
        }
      }),
      { numRuns: 500 },
    );
  });

  it("monotonic: adding a missing clause never lowers overall", () => {
    fc.assert(
      fc.property(flagsArb, missingsArb, missingArb, (flags, missing, extra) => {
        expect(rollup(flags, [...missing, extra]).overall).toBeGreaterThanOrEqual(rollup(flags, missing).overall);
      }),
      { numRuns: 500 },
    );
  });

  it("saturating: 100 flags never exceed 100 anywhere in the result", () => {
    fc.assert(
      fc.property(fc.array(flagArb(), { minLength: 100, maxLength: 100 }), missingsArb, (flags, missing) => {
        const r = rollup(flags, missing);
        expect(r.overall).toBeLessThanOrEqual(100);
        expect(r.aggregate_component).toBeLessThanOrEqual(100);
        expect(r.nuclear_floor).toBeLessThanOrEqual(100);
        expect(r.missing_component).toBeLessThanOrEqual(15);
        for (const c of CATEGORIES) expect(r.category_scores[c]).toBeLessThanOrEqual(100);
        expect(Number.isInteger(r.overall)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it("saturating: 100 maxed non-nuclear flags land exactly on 100, not above", () => {
    const flags = Array.from({ length: 100 }, () => flag({ tier: 1, normalized: 100 }));
    expect(rollup(flags, []).overall).toBe(100);
  });

  it("each rule counts once per lease, at its largest contribution", () => {
    const once = rollup([flag({ rule_id: "IND_X", tier: 1, normalized: 60 })], []).overall;
    const repeated = rollup(
      [
        flag({ rule_id: "IND_X", tier: 1, normalized: 60, span: { start: 0, end: 10 } }),
        flag({ rule_id: "IND_X", tier: 1, normalized: 40, span: { start: 100, end: 110 } }),
        flag({ rule_id: "IND_X", tier: 1, normalized: 60, span: { start: 200, end: 210 } }),
        flag({ rule_id: "IND_X", tier: 1, normalized: 60, span: { start: 300, end: 310 } }),
      ],
      [],
    );
    expect(repeated.overall).toBe(once);
    expect(repeated.flag_counts.tier1).toBe(4); // counts still report every flag
    // A different rule still adds, at half weight.
    expect(rollup([flag({ rule_id: "A", tier: 1, normalized: 60 }), flag({ rule_id: "B", tier: 1, normalized: 60 })], []).overall).toBe(90);
  });

  it("monotonic under repetition: adding a weaker repeat of a rule never changes overall", () => {
    fc.assert(
      fc.property(flagsArb, (flags) => {
        const strongest = flags.find((f) => !f.nuclear);
        if (strongest === undefined) return;
        const weaker: RollupFlag = { ...strongest, scoring: { normalized: Math.max(0, strongest.scoring.normalized - 1) } };
        expect(rollup([...flags, weaker], []).overall).toBe(rollup(flags, []).overall);
      }),
      { numRuns: 200 },
    );
  });

  it("nuclear: any single nuclear flag on an otherwise clean lease gives overall ≥ 76 and the lawyer band", () => {
    fc.assert(
      fc.property(flagArb({ nuclear: true }), (nuke) => {
        const r = rollup([nuke], []);
        expect(r.overall).toBeGreaterThanOrEqual(76);
        expect(r.band).toBe("lawyer");
        expect(r.nuclear_floor).toBeGreaterThanOrEqual(76);
        expect(r.category_scores[nuke.category]).toBeGreaterThanOrEqual(76);
        expect(r.flag_counts.nuclear).toBe(1);
      }),
      { numRuns: 500 },
    );
  });

  it("nuclear: the floor survives any number of other flags and missing clauses", () => {
    fc.assert(
      fc.property(flagArb({ nuclear: true }), flagsArb, missingsArb, (nuke, flags, missing) => {
        expect(rollup([...flags, nuke], missing).overall).toBeGreaterThanOrEqual(76);
      }),
      { numRuns: 300 },
    );
  });

  it("nuclear: a nuclear flag with normalized 40 lifts overall to 76, not to 40 (the SCHEMA.md example)", () => {
    const r = rollup([flag({ nuclear: true, normalized: 40, category: "indemnity" })], []);
    expect(r.overall).toBe(76);
    expect(r.nuclear_floor).toBe(76);
    expect(r.aggregate_component).toBe(0);
    expect(r.category_scores.indemnity).toBe(76);
  });

  it("nuclear: a nuclear flag above 76 sets the floor to its own normalized score", () => {
    expect(rollup([flag({ nuclear: true, normalized: 91 })], []).overall).toBe(91);
  });

  it("nuclear flags do not enter the aggregate", () => {
    const r = rollup([flag({ nuclear: true, normalized: 100 })], []);
    expect(r.aggregate_component).toBe(0);
  });

  it("order-independent: shuffling flags and missing clauses yields an identical ScoreResult", () => {
    fc.assert(
      fc.property(flagsArb, missingsArb, fc.nat(), (flags, missing, seed) => {
        const shuffled = fc.sample(fc.shuffledSubarray(flags, { minLength: flags.length }), { seed, numRuns: 1 })[0]!;
        const shuffledMissing = fc.sample(fc.shuffledSubarray(missing, { minLength: missing.length }), { seed, numRuns: 1 })[0]!;
        expect(rollup(shuffled, shuffledMissing)).toEqual(rollup(flags, missing));
      }),
      { numRuns: 200 },
    );
  });

  it("deterministic: the same input twice is deep-equal", () => {
    fc.assert(
      fc.property(flagsArb, missingsArb, (flags, missing) => {
        expect(rollup(flags, missing)).toEqual(rollup(flags, missing));
      }),
    );
  });

  it("every category score is at most overall, and every category is present", () => {
    fc.assert(
      fc.property(flagsArb, missingsArb, (flags, missing) => {
        const r = rollup(flags, missing);
        expect(Object.keys(r.category_scores)).toEqual([...CATEGORIES]);
        for (const c of CATEGORIES) expect(r.category_scores[c]).toBeLessThanOrEqual(r.overall);
      }),
    );
  });

  it("overall is reconstructible from the reported components", () => {
    fc.assert(
      fc.property(flagsArb, missingsArb, (flags, missing) => {
        const r = rollup(flags, missing);
        const expected = Math.min(100, Math.max(Math.min(100, r.aggregate_component + r.missing_component), r.nuclear_floor));
        expect(r.overall).toBe(expected);
        expect(r.band).toBe(bandFor(r.overall));
      }),
    );
  });

  it("flag_counts add up", () => {
    fc.assert(
      fc.property(flagsArb, (flags) => {
        const r = rollup(flags, []);
        const { tier1, tier2, tier3, tier4, nuclear } = r.flag_counts;
        expect(tier1 + tier2 + tier3 + tier4).toBe(flags.length);
        expect(nuclear).toBe(flags.filter((f) => f.nuclear).length);
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// §5.5 Rollup — exact values
// ---------------------------------------------------------------------------

describe("rollup (§5.5) — exact values", () => {
  it("a clean lease scores 0 in the standard band with null exposure", () => {
    const r = rollup([], []);
    expect(r).toEqual({
      overall: 0,
      band: "standard",
      aggregate_component: 0,
      nuclear_floor: 0,
      missing_component: 0,
      category_scores: Object.fromEntries(CATEGORIES.map((c) => [c, 0])),
      total_exposure_cents: null,
      flag_counts: { tier1: 0, tier2: 0, tier3: 0, tier4: 0, nuclear: 0 },
    });
  });

  it("applies tier weights: one flag at 50 scores 50·w(tier)", () => {
    expect(rollup([flag({ tier: 1, normalized: 50 })], []).overall).toBe(50);
    expect(rollup([flag({ tier: 2, normalized: 50 })], []).overall).toBe(40);
    expect(rollup([flag({ tier: 3, normalized: 50 })], []).overall).toBe(35);
    expect(rollup([flag({ tier: 4, normalized: 50 })], []).overall).toBe(25);
  });

  it("combines worst-first with halving, never additively", () => {
    // Two tier-1 flags at 60: 0.6 + 0.5 * 0.6 = 0.9 → 90, not 120.
    expect(combine([flag({ tier: 1, normalized: 60 }), flag({ tier: 1, normalized: 60 })])).toBeCloseTo(90, 10);
    expect(rollup([flag({ tier: 1, normalized: 60 }), flag({ tier: 1, normalized: 60 })], []).overall).toBe(90);
    // Eleven small "standard" flags at 30 stay far from red: 0.15 * (1 + .5 + .25 ...) < 0.3.
    const boilerplate = Array.from({ length: 11 }, () => flag({ tier: 1, normalized: 30, deviation: { status: "standard" } }));
    expect(rollup(boilerplate, []).overall).toBeLessThanOrEqual(30);
  });

  it("weights a rule by its deviation status", () => {
    expect(rollup([flag({ tier: 1, normalized: 80, deviation: { status: "standard" } })], []).overall).toBe(40);
    expect(rollup([flag({ tier: 1, normalized: 80, deviation: { status: "uncommon" } })], []).overall).toBe(60);
    expect(rollup([flag({ tier: 1, normalized: 80, deviation: { status: "aggressive" } })], []).overall).toBe(80);
    expect(rollup([flag({ tier: 1, normalized: 80, deviation: { status: "rare" } })], []).overall).toBe(80);
  });

  it("caps the missing component at 15 and weights risk points by 0.6", () => {
    const m = (risk_points: number): RollupMissing => ({ category: "deposit", risk_points });
    expect(rollup([], [m(10)]).missing_component).toBe(6);
    expect(rollup([], [m(10), m(8)]).missing_component).toBe(11);
    expect(rollup([], [m(12), m(12), m(12)]).missing_component).toBe(15);
    expect(rollup([], [m(12), m(12), m(12)]).overall).toBe(15);
  });

  it("adds the missing component to the aggregate and caps the sum at 100", () => {
    const r = rollup([flag({ tier: 1, normalized: 100 })], [{ category: "deposit", risk_points: 12 }]);
    expect(r.aggregate_component).toBe(100);
    expect(r.missing_component).toBe(7);
    expect(r.overall).toBe(100);
  });

  it("scores categories independently", () => {
    const r = rollup(
      [flag({ tier: 1, normalized: 50, category: "fees" }), flag({ tier: 1, normalized: 30, category: "entry", span: { start: 100, end: 120 } })],
      [{ category: "deposit", risk_points: 10 }],
    );
    expect(r.category_scores.fees).toBe(50);
    expect(r.category_scores.entry).toBe(30);
    expect(r.category_scores.deposit).toBe(6);
    expect(r.category_scores.rent).toBe(0);
    expect(r.overall).toBe(Math.round(100 * (0.5 + 0.5 * 0.3)) + 6);
  });
});

describe("totalExposureCents", () => {
  it("is null with no priced flags", () => {
    expect(totalExposureCents([flag()])).toBeNull();
  });
  it("sums non-overlapping spans and takes the max within overlapping ones", () => {
    const a = flag({ span: { start: 0, end: 100 }, exposure: { amount_cents: 240_000 } });
    const b = flag({ span: { start: 50, end: 120 }, exposure: { amount_cents: 480_000 } }); // overlaps a
    const c = flag({ span: { start: 500, end: 600 }, exposure: { amount_cents: 100_000 } });
    const d = flag({ span: { start: 550, end: 560 }, exposure: { amount_cents: null } }); // unpriced, ignored
    expect(totalExposureCents([c, d, a, b])).toBe(480_000 + 100_000);
  });
  it("treats touching spans as non-overlapping", () => {
    const a = flag({ span: { start: 0, end: 100 }, exposure: { amount_cents: 1 } });
    const b = flag({ span: { start: 100, end: 200 }, exposure: { amount_cents: 2 } });
    expect(totalExposureCents([a, b])).toBe(3);
  });
});
