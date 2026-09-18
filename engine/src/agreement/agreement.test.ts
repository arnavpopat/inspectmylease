/**
 * Comparing two models' decisions.
 *
 * The thing this must never do is make a swap look safe. Every counter here
 * is one a cheaper model would like to be flattered on: a dropped flag, a
 * fallback, a candidate set that does not line up.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compareLease, compareRuns, formatReport, type DumpCandidate, type LeaseRun, type RunDump } from "./index";

const values = { days: null, multiple: null, amount_cents: null, percent: null };

function candidate(rule_id: string, start: number, confirmed: boolean, over: Partial<DumpCandidate> = {}): DumpCandidate {
  return {
    rule_id,
    start,
    excerpt: `text for ${rule_id}`,
    outcome: { kind: "classified", classification: { confirmed, classification: confirmed ? rule_id.toLowerCase() : "not_applicable", confidence: "high", extracted_values: values } },
    ...over,
  };
}

const fallback = (rule_id: string, start: number, reason = "leak_guard"): DumpCandidate => ({
  rule_id,
  start,
  excerpt: `text for ${rule_id}`,
  outcome: { kind: "fallback", reason, detail: null },
});

const run = (cands: DumpCandidate[], overall = 50, band = "significant"): LeaseRun => ({ score: { overall, band }, candidates: cands });

describe("comparing one lease", () => {
  it("counts a matching call as agreement", () => {
    const a = run([candidate("ENTRY_NO_NOTICE", 10, true), candidate("DEP_NO_ITEMIZATION", 90, false)]);
    const r = compareLease("l.pdf", a, a);
    expect(r).toMatchObject({ compared: 2, agreed: 2, lostFlags: 0, addedFlags: 0, unmatched: 0, bandChanged: false });
    expect(r.disagreements).toEqual([]);
  });

  it("separates a dropped flag from an invented one", () => {
    const base = run([candidate("ENTRY_NO_NOTICE", 10, true), candidate("DEP_NO_ITEMIZATION", 90, false)]);
    const cand = run([candidate("ENTRY_NO_NOTICE", 10, false), candidate("DEP_NO_ITEMIZATION", 90, true)]);
    const r = compareLease("l.pdf", base, cand);
    // Under-reporting a hostile lease and inventing a problem are different
    // failures, and only one of them is a refund.
    expect(r).toMatchObject({ compared: 2, agreed: 0, lostFlags: 1, addedFlags: 1 });
    expect(r.disagreements.map((d) => d.kind)).toEqual(["confirmed", "confirmed"]);
  });

  it("catches the same call read off different numbers", () => {
    const withDays = (n: number): DumpCandidate => ({
      ...candidate("FEE_LATE_DAILY_COMPOUND", 5, true),
      outcome: { kind: "classified", classification: { confirmed: true, classification: "fee_late_daily_compound", confidence: "high", extracted_values: { ...values, days: n } } },
    });
    const r = compareLease("l.pdf", run([withDays(3)]), run([withDays(10)]));
    // Agreed that it is a problem; disagreed about the clause's terms, which
    // is what exposure and severity are computed from.
    expect(r).toMatchObject({ compared: 1, agreed: 1 });
    expect(r.disagreements).toEqual([expect.objectContaining({ kind: "values", baseline: "days=3", candidate: "days=10" })]);
  });

  it("reports a fallback on one side without counting it as a decision", () => {
    const r = compareLease("l.pdf", run([candidate("ENTRY_NO_NOTICE", 10, true)]), run([fallback("ENTRY_NO_NOTICE", 10)]));
    expect(r).toMatchObject({ compared: 0, agreed: 0, fallbackOnly: 1 });
    expect(r.disagreements[0]).toMatchObject({ kind: "fallback", candidate: "fallback(leak_guard)" });
  });

  it("does not count two fallbacks as an agreement", () => {
    const r = compareLease("l.pdf", run([fallback("ENTRY_NO_NOTICE", 10)]), run([fallback("ENTRY_NO_NOTICE", 10)]));
    expect(r).toMatchObject({ compared: 0, agreed: 0, fallbackOnly: 0 });
    expect(r.disagreements).toEqual([]);
  });

  it("flags a candidate set that does not line up, from either side", () => {
    const base = run([candidate("ENTRY_NO_NOTICE", 10, true), candidate("DEP_NO_ITEMIZATION", 90, true)]);
    const cand = run([candidate("ENTRY_NO_NOTICE", 10, true), candidate("DISP_JURY_WAIVER", 300, true)]);
    // One clause each side that the other never saw.
    expect(compareLease("l.pdf", base, cand)).toMatchObject({ compared: 1, agreed: 1, unmatched: 2 });
  });

  it("treats the same rule at a different position as a different clause", () => {
    const r = compareLease("l.pdf", run([candidate("ENTRY_NO_NOTICE", 10, true)]), run([candidate("ENTRY_NO_NOTICE", 11, true)]));
    expect(r).toMatchObject({ compared: 0, unmatched: 2 });
  });

  it("notices the band moving, which is what a reader actually sees", () => {
    const r = compareLease("l.pdf", run([candidate("X", 1, true)], 78, "lawyer"), run([candidate("X", 1, true)], 54, "significant"));
    expect(r.bandChanged).toBe(true);
  });
});

describe("comparing whole runs", () => {
  const base: RunDump = { "a.pdf": run([candidate("ENTRY_NO_NOTICE", 10, true)]), "b.pdf": run([candidate("DEP_NO_ITEMIZATION", 4, true)], 80, "lawyer") };

  it("totals across leases and reports the rate", () => {
    const cand: RunDump = { "a.pdf": run([candidate("ENTRY_NO_NOTICE", 10, true)]), "b.pdf": run([candidate("DEP_NO_ITEMIZATION", 4, false)], 20, "minor") };
    const r = compareRuns(base, cand);
    expect(r).toMatchObject({ compared: 2, agreed: 1, rate: 0.5, lostFlags: 1, addedFlags: 0, bandChanges: 1 });
  });

  it("is 0% rather than 100% when there was nothing to compare", () => {
    expect(compareRuns({}, {}).rate).toBe(0);
  });

  it("names leases missing from either side instead of dropping them", () => {
    const r = compareRuns(base, { "a.pdf": run([candidate("ENTRY_NO_NOTICE", 10, true)]), "c.pdf": run([]) });
    expect(r.leasesOnlyInBaseline).toEqual(["b.pdf"]);
    expect(r.leasesOnlyInCandidate).toEqual(["c.pdf"]);
    expect(r.leases).toHaveLength(1);
  });
});

describe("the report", () => {
  it("puts an unusable comparison in front of the reader, not in a footnote", () => {
    const r = compareRuns({ "a.pdf": run([candidate("X", 1, true)]) }, { "a.pdf": run([candidate("X", 2, true)]) });
    const text = formatReport(r, "sonnet", "haiku");
    expect(text).toContain("WARNING");
    expect(text).toContain("not a like-for-like comparison");
  });

  it("marks a band change", () => {
    const r = compareRuns({ "a.pdf": run([candidate("X", 1, true)], 78, "lawyer") }, { "a.pdf": run([candidate("X", 1, true)], 20, "minor") });
    expect(formatReport(r, "sonnet", "haiku")).toContain("** CHANGED **");
  });
});

describe("this module is development-only", () => {
  const read = (p: string): string => readFileSync(new URL(p, import.meta.url), "utf8");
  it("nothing a user can reach imports it", () => {
    for (const f of ["../analyze.ts", "../pipeline.ts", "../index.ts", "../result.ts"]) {
      expect(read(f), f).not.toMatch(/from "\.\/agreement|from "\.\.\/agreement|agreement\/index/);
    }
    for (const f of ["../../../api/src/app.ts", "../../../api/src/server.ts"]) {
      expect(read(f), f).not.toMatch(/agreement/);
    }
  });
});
