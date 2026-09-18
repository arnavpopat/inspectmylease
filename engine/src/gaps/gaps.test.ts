import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runPatternPass } from "../pattern-pass";
import { normalize } from "../pattern-pass/normalize";
import { chunkLease, findGaps, GAP_SYSTEM_PROMPT, locateQuote, parseGapResponse } from "./index";
import type { Classifier } from "../classify";

const LEASE = [
  "1. RENT. Rent is $2,400 per month, due on the first.",
  "7. ENTRY. Landlord may enter the premises at any time without notice.",
  "8. GUESTS. You must be present and remain at the Residence while any guest is visiting.",
  "9. KEYS. A $150 re-key charge applies if you lose a key.",
].join("\n\n");

/** Answers with whatever findings the test scripts in. */
function scripted(items: { quote: string; concern: string; suggested_rule: string }[]): Classifier & { chunks: number } {
  const c = { chunks: 0, async complete(_s: string, _u: string) { c.chunks++; return JSON.stringify(items); } };
  return c;
}

describe("chunkLease", () => {
  it("splits at clause boundaries and covers the whole document", () => {
    const long = Array.from({ length: 40 }, (_, i) => `${i + 1}. SECTION ${i + 1}. ${"Filler sentence that carries no risk. ".repeat(8)}`).join("\n\n");
    const n = normalize(long);
    const chunks = chunkLease(n, 2000);
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) expect(c.text.length).toBeGreaterThan(0);
    // No clause is cut in half: every chunk starts at a section heading.
    for (const c of chunks) expect(c.text).toMatch(/^\d+\. SECTION/);
    expect(chunks.map((c) => c.text).join(" ").replace(/\s+/g, "").length).toBe(n.text.replace(/\s+/g, "").length);
  });

  it("returns one chunk for a short lease", () => {
    expect(chunkLease(normalize(LEASE)).length).toBe(1);
  });
});

describe("parseGapResponse", () => {
  it("accepts a well-formed array and normalizes the rule name", () => {
    const out = parseGapResponse('[{"quote":"you must be present while any guest is visiting","concern":"You cannot leave a guest alone.","suggested_rule":"use guest presence"}]');
    expect(out).toEqual([{ quote: "you must be present while any guest is visiting", concern: "You cannot leave a guest alone.", suggested_rule: "USE_GUEST_PRESENCE" }]);
  });
  it("survives a malformed answer without throwing", () => {
    for (const bad of ["not json", "{}", "[1,2]", '[{"quote":"short"}]', '[{"concern":"no quote"}]']) {
      expect(parseGapResponse(bad)).toEqual([]);
    }
  });
  it("strips code fences", () => {
    expect(parseGapResponse('```json\n[{"quote":"a quote long enough","concern":"c","suggested_rule":"R"}]\n```')).toHaveLength(1);
  });
});

describe("locateQuote", () => {
  const hay = "you must be present and remain at the residence while any guest is visiting the unit";
  it("finds an exact quote regardless of whitespace and case", () => {
    expect(locateQuote(hay, "You  must   be present")).toBe(0);
  });
  it("falls back to the opening words when the model trims the tail", () => {
    expect(locateQuote(hay, "you must be present and remain at the residence while any guest is visiting the unit AND THEN SOME MORE")).toBeGreaterThanOrEqual(0);
  });
  it("returns null for a quote that is not there", () => {
    expect(locateQuote(hay, "the landlord shall paint the walls every spring")).toBeNull();
  });
});

describe("findGaps", () => {
  it("marks a finding as covered when a rule already flags that clause", async () => {
    const candidates = runPatternPass(LEASE);
    expect(candidates.map((c) => c.rule_id)).toContain("ENTRY_NO_NOTICE");
    const classifier = scripted([
      { quote: "Landlord may enter the premises at any time without notice", concern: "They can walk in unannounced.", suggested_rule: "ENTRY_ANYTIME" },
      { quote: "You must be present and remain at the Residence while any guest is visiting", concern: "You cannot leave a guest alone in your home.", suggested_rule: "USE_GUEST_PRESENCE" },
    ]);
    const gaps = await findGaps(LEASE, candidates, classifier);
    const byRule = Object.fromEntries(gaps.map((g) => [g.suggested_rule, g]));
    expect(byRule["ENTRY_ANYTIME"]!.covered).toBe(true);
    expect(byRule["ENTRY_ANYTIME"]!.covered_by).toBe("ENTRY_NO_NOTICE");
    expect(byRule["USE_GUEST_PRESENCE"]!.covered).toBe(false);
    expect(byRule["USE_GUEST_PRESENCE"]!.offset).toBeGreaterThan(0);
  });

  it("returns findings in document order and drops duplicates", async () => {
    const classifier = scripted([
      { quote: "A $150 re-key charge applies if you lose a key", concern: "Losing a key costs $150.", suggested_rule: "FEE_REKEY" },
      { quote: "A $150 re-key charge applies if you lose a key", concern: "duplicate", suggested_rule: "FEE_REKEY" },
      { quote: "Rent is $2,400 per month, due on the first", concern: "Rent is due on the first.", suggested_rule: "RENT_DUE" },
    ]);
    const gaps = await findGaps(LEASE, [], classifier);
    expect(gaps.map((g) => g.suggested_rule)).toEqual(["RENT_DUE", "FEE_REKEY"]);
  });

  it("a model that fails on a chunk costs that chunk, not the run", async () => {
    const flaky: Classifier = { async complete() { throw new Error("down"); } };
    await expect(findGaps(LEASE, [], flaky)).resolves.toEqual([]);
  });

  it("the prompt asks for verbatim quotes and excludes boilerplate", () => {
    expect(GAP_SYSTEM_PROMPT).toMatch(/copied EXACTLY/);
    expect(GAP_SYSTEM_PROMPT).toMatch(/Ignore boilerplate/);
  });
});

describe("this module is development-only", () => {
  const read = (p: string): string => readFileSync(new URL(p, import.meta.url), "utf8");
  it("nothing a user can reach imports it", () => {
    for (const f of ["../analyze.ts", "../pipeline.ts", "../index.ts", "../result.ts"]) {
      expect(read(f), f).not.toMatch(/from "\.\/gaps|from "\.\.\/gaps|gaps\/index/);
    }
    for (const f of ["../../../api/src/app.ts", "../../../api/src/server.ts"]) {
      expect(read(f), f).not.toMatch(/gaps/);
    }
  });
});
