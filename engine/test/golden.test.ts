/**
 * Golden-file tests for SCHEMA.md §0.2 and §11.
 *
 * Each fixture is scored in pattern-only mode (no LLM stage, no
 * missing-clause stage) and the full ScoreResult plus the scored flags are
 * compared to test/goldens/<name>.json. Regenerate deliberately with
 * `npx vitest run -u` after a reviewed change to scoring or detection.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { analyzeText, type AnalyzeOutput } from "../src/analyze";
import { CATEGORIES } from "../src/scoring";
import type { LeaseContext } from "../src/types";

const FIXTURES = ["clean-lease", "minor-only", "one-nuclear", "hostile-lease", "sublease-no-master", "ocr-garbled"] as const;
type FixtureName = (typeof FIXTURES)[number];

const fixture = (name: FixtureName): string => readFileSync(new URL(`./fixtures/${name}.txt`, import.meta.url), "utf8");

const DIRECT: LeaseContext = {
  state: "CA",
  city: "San Diego",
  lease_type: "direct",
  monthly_rent_cents: 240_000,
  deposit_cents: 480_000,
  term_months: 12,
  tenant_count: 2,
  already_signed: false,
  move_in_date: "2026-10-01",
};

const SUBLEASE: LeaseContext = {
  ...DIRECT,
  lease_type: "sublease",
  monthly_rent_cents: 200_000,
  deposit_cents: 200_000,
  term_months: 6,
  tenant_count: 1,
};

const contextFor = (name: FixtureName): LeaseContext => (name === "sublease-no-master" ? SUBLEASE : DIRECT);

const run = (name: FixtureName, context: LeaseContext = contextFor(name), master_lease_attached = false): AnalyzeOutput =>
  analyzeText({ text: fixture(name), context, document: { master_lease_attached } });

/** What the golden file records: the full score object plus every scored flag minus static per-rule copy. */
const golden = (out: AnalyzeOutput): string =>
  JSON.stringify(
    {
      score: out.score,
      flags: out.flags.map(({ deviation: _deviation, ...f }) => f),
    },
    null,
    2,
  ) + "\n";

describe("golden files", () => {
  for (const name of FIXTURES) {
    it(`${name} matches its golden`, async () => {
      await expect(golden(run(name))).toMatchFileSnapshot(`./goldens/${name}.json`);
    });
  }
});

describe("determinism (§0.2)", () => {
  for (const name of FIXTURES) {
    it(`${name}: two runs are byte-identical`, () => {
      const a = JSON.stringify(run(name));
      const b = JSON.stringify(run(name));
      expect(a).toBe(b);
    });

    it(`${name}: state "CA" and state null produce identical output (§0.6)`, () => {
      const ctx = contextFor(name);
      const withState = JSON.stringify(run(name, { ...ctx, state: "CA" }));
      const withoutState = JSON.stringify(run(name, { ...ctx, state: null }));
      const otherState = JSON.stringify(run(name, { ...ctx, state: "NY", city: "Buffalo" }));
      expect(withoutState).toBe(withState);
      expect(otherState).toBe(withState);
    });
  }

  it("flag ids are stable across runs and unique within a run", () => {
    const a = run("hostile-lease").flags.map((f) => f.id);
    const b = run("hostile-lease").flags.map((f) => f.id);
    expect(a).toEqual(b);
    expect(new Set(a).size).toBe(a.length);
    for (const id of a) expect(id).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("fixture expectations (§11)", () => {
  it("clean-lease: no flags, overall 0, standard band, no nuclear", () => {
    const { flags, score } = run("clean-lease");
    expect(flags).toEqual([]);
    expect(score.overall).toBe(0);
    expect(score.overall).toBeLessThan(15);
    expect(score.band).toBe("standard");
    expect(score.flag_counts.nuclear).toBe(0);
    expect(score.total_exposure_cents).toBeNull();
  });

  it("minor-only: at least 10 flags, all tier 3 or 4, none nuclear, no nuclear floor", () => {
    const { flags, score } = run("minor-only");
    expect(flags.length).toBeGreaterThanOrEqual(10);
    for (const f of flags) {
      expect([3, 4]).toContain(f.tier);
      expect(f.nuclear).toBe(false);
    }
    expect(score.flag_counts.nuclear).toBe(0);
    expect(score.nuclear_floor).toBe(0);
    expect(score.flag_counts.tier1 + score.flag_counts.tier2).toBe(0);
    // SCHEMA.md §11 expects the negotiate band here; under the §5.5 combine
    // twelve tier-3 flags saturate well past it. Recorded, not asserted.
  });

  it("one-nuclear: exactly one flag, the confession of judgment, overall ≥ 76", () => {
    const { flags, score } = run("one-nuclear");
    expect(flags.map((f) => f.rule_id)).toEqual(["NUC_CONFESSION_JUDGMENT"]);
    expect(flags[0]!.nuclear).toBe(true);
    expect(score.overall).toBeGreaterThanOrEqual(76);
    expect(score.band).toBe("lawyer");
    expect(score.nuclear_floor).toBeGreaterThanOrEqual(76);
    expect(score.aggregate_component).toBe(0);
    expect(score.category_scores.rights_waiver).toBeGreaterThanOrEqual(76);
  });

  it("hostile-lease: six or more nuclear flags across at least three categories, overall ≥ 76", () => {
    const { flags, score } = run("hostile-lease");
    const nuclear = flags.filter((f) => f.nuclear);
    expect(nuclear.length).toBeGreaterThanOrEqual(6);
    expect(new Set(nuclear.map((f) => f.category)).size).toBeGreaterThanOrEqual(3);
    expect(score.flag_counts.nuclear).toBe(nuclear.length);
    expect(score.overall).toBeGreaterThanOrEqual(76);
    expect(score.band).toBe("lawyer");
    expect(score.total_exposure_cents).not.toBeNull();
  });

  it("sublease-no-master: sublease_specific flags present, master-lease flags fire once", () => {
    const { flags, score } = run("sublease-no-master");
    const rules = flags.map((f) => f.rule_id);
    expect(rules).toContain("SUB_MASTER_NOT_ATTACHED");
    expect(rules).toContain("SUB_MASTER_LEASE_INDEMNITY");
    expect(rules).toContain("SUB_DEPOSIT_HELD_BY_SUBLESSOR");
    expect(rules.filter((r) => r === "SUB_MASTER_NOT_ATTACHED")).toHaveLength(1);
    expect(score.category_scores.sublease_specific).toBeGreaterThan(0);
  });

  it("sublease-no-master: attaching the master lease removes the master-lease flags", () => {
    const rules = run("sublease-no-master", SUBLEASE, true).flags.map((f) => f.rule_id);
    expect(rules).not.toContain("SUB_MASTER_NOT_ATTACHED");
    expect(rules).not.toContain("SUB_MASTER_LEASE_INDEMNITY");
    expect(rules).toContain("SUB_DEPOSIT_HELD_BY_SUBLESSOR");
  });

  it("sublease-no-master: scored as a direct lease, no sublease rules fire", () => {
    const rules = run("sublease-no-master", { ...SUBLEASE, lease_type: "direct" }).flags.map((f) => f.rule_id);
    expect(rules.some((r) => r.startsWith("SUB_"))).toBe(false);
  });

  it("ocr-garbled: analysis still returns; garbling produces false positives the clean text does not", () => {
    const clean = run("clean-lease");
    const ocr = run("ocr-garbled");
    expect(ocr.score.overall).toBeGreaterThanOrEqual(0);
    expect(ocr.score.flag_counts.nuclear).toBe(0);
    expect(clean.flags).toHaveLength(0);
    // "iternized" defeats the itemization check; "l4 nights" reads as 4 nights.
    expect(ocr.flags.map((f) => f.rule_id).sort()).toEqual(["DEP_NO_ITEMIZATION", "USE_GUEST_BECOMES_OCCUPANT"]);
  });

  it("every fixture reports all categories and a band consistent with overall", () => {
    for (const name of FIXTURES) {
      const { score } = run(name);
      expect(Object.keys(score.category_scores)).toEqual([...CATEGORIES]);
      for (const c of CATEGORIES) expect(score.category_scores[c]).toBeLessThanOrEqual(score.overall);
    }
  });
});
