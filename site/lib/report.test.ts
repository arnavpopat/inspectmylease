/**
 * The port kept the words.
 *
 * Every string here is asserted verbatim against what web/index.html showed.
 * The migration is a change of runtime; a reader should not be able to tell
 * it happened, and a sentence that quietly reworded itself is the most
 * likely way for that to go wrong.
 */
import { describe, expect, it } from "vitest";
import type { Flag } from "@inspectmylease/engine";
import { LEVEL_LABEL, checksLine, countLine, groupFlags, levelOf, money, placesLabel, sortFlags, totalPlacesLabel } from "./report";

/** A full Scoring, so the fixtures are the real shape rather than a cast. */
const scoring = (band: Flag["scoring"]["band"], normalized: number): Flag["scoring"] =>
  ({ severity: 3, likelihood: 0.5, asymmetry: 1, raw: 0.3, normalized, band });

const flag = (over: Partial<Flag> & { rule_id: string }): Flag =>
  ({ nuclear: false, scoring: scoring("standard", 10), ...over }) as Flag;

describe("levels", () => {
  it("labels each level the way the page did", () => {
    expect(LEVEL_LABEL.nuclear).toBe("Serious: don't sign without advice");
    expect(LEVEL_LABEL.serious).toBe("Serious");
    expect(LEVEL_LABEL["worth-fixing"]).toBe("Worth fixing");
    expect(LEVEL_LABEL.minor).toBe("Minor");
  });

  it("maps a flag to its level, nuclear before band", () => {
    expect(levelOf(flag({ rule_id: "A", nuclear: true, scoring: scoring("standard", 1) })).key).toBe("nuclear");
    for (const [band, key] of [["lawyer", "serious"], ["significant", "serious"], ["negotiate", "worth-fixing"], ["standard", "minor"]] as const) {
      expect(levelOf(flag({ rule_id: "A", scoring: { band, normalized: 50 } as Flag["scoring"] })).key, band).toBe(key);
    }
  });
});

describe("ordering and grouping", () => {
  it("puts nuclear first, then the highest score", () => {
    const flags = [
      flag({ rule_id: "LOW", scoring: scoring("standard", 10) }),
      flag({ rule_id: "NUKE", nuclear: true, scoring: scoring("standard", 5) }),
      flag({ rule_id: "HIGH", scoring: scoring("lawyer", 90) }),
    ];
    expect(sortFlags(flags).map((f) => f.rule_id)).toEqual(["NUKE", "HIGH", "LOW"]);
  });

  it("shows one card per kind of problem, strongest instance leading", () => {
    // A holdover penalty repeated across the addenda must not bury the rest.
    const flags = [
      flag({ rule_id: "HOLDOVER", scoring: scoring("negotiate", 40) }),
      flag({ rule_id: "HOLDOVER", scoring: scoring("lawyer", 80) }),
      flag({ rule_id: "ENTRY", scoring: scoring("significant", 60) }),
    ];
    const groups = groupFlags(flags);
    expect(groups.map((g) => g.primary.rule_id)).toEqual(["HOLDOVER", "ENTRY"]);
    expect(groups[0]!.primary.scoring.normalized).toBe(80);
    expect(groups[0]!.others).toHaveLength(1);
    expect(groups[1]!.others).toEqual([]);
  });
});

describe("the sentences", () => {
  it("counts in words, singular and plural", () => {
    expect(countLine(1)).toBe("We found one thing worth your attention.");
    expect(countLine(4)).toBe("We found 4 things worth your attention.");
    expect(placesLabel(1)).toBe("one other place");
    expect(placesLabel(3)).toBe("3 other places");
    expect(totalPlacesLabel(6)).toBe("6 places in the lease");
  });

  it("says nothing about checks when there are none to report", () => {
    expect(checksLine(64)).toBe("We checked this lease against 64 kinds of clause that commonly cost renters money.");
    expect(checksLine(0)).toBe("");
  });
});

describe("money", () => {
  it("formats cents as a price", () => {
    expect(money(799, "usd")).toBe("$7.99");
    expect(money(2499, "usd")).toBe("$24.99");
  });

  it("falls back rather than throwing on a currency it cannot format", () => {
    expect(money(799, "not-a-currency")).toBe("$7.99");
  });
});
