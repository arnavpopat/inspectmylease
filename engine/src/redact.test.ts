import { describe, expect, it } from "vitest";
import { redactDeep, redactText } from "./redact";

describe("what the masker removes", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["Notices go to manager@oakview-properties.com before the fifth.", "[email removed]"],
    ["Call the office at (415) 555-0134 during business hours.", "[phone removed]"],
    ["The premises at 1847 Fillmore Street are leased as-is.", "[address removed]"],
    ["Resident occupies Apartment 4B under this agreement.", "[unit removed]"],
    ["Mail is delivered to the office in CA 94115 each morning.", "[postal code removed]"],
  ];
  for (const [input, marker] of cases) {
    it(`masks the ${marker.slice(1, -9).trim()}`, () => {
      const out = redactText(input);
      expect(out).toContain(marker);
      expect(out).not.toBe(input);
    });
  }

  it("masks a party defined by name, keeping the role", () => {
    const out = redactText('Landlord ("Oakview Properties LLC") may enter the premises.');
    expect(out).toBe("Landlord may enter the premises.");
  });
});

describe("what the masker leaves alone", () => {
  it("keeps money, dates and durations, because they are the finding", () => {
    for (const s of [
      "A fee of $2,400 is due within 30 days of the end of the term.",
      "The deposit is 10000 cents short of two months' rent.",
      "Rent rises 4.5% on January 1, 2027.",
    ]) {
      expect(redactText(s)).toBe(s);
    }
  });

  it("does not mistake an ordinary word for an address", () => {
    // The bug this test exists for: "unit habitable" is not a door number.
    expect(redactText("You give up the landlord's duty to keep the unit habitable.")).toBe("You give up the landlord's duty to keep the unit habitable.");
    expect(redactText("Each unit is metered separately.")).toBe("Each unit is metered separately.");
    expect(redactText("Suite of remedies available to the landlord.")).toBe("Suite of remedies available to the landlord.");
  });
});

describe("masking a whole report", () => {
  it("reaches every string, at every depth, and changes nothing else", () => {
    const report = {
      score: { overall: 84, band: "lawyer" },
      flags: [{ headline: "Notice goes to leasing@example.com", nuclear: true, tiers: [1, 2], excerpt: "Premises: 1847 Fillmore Street." }],
      note: null,
    };
    const out = redactDeep(report);
    expect(out.score).toEqual({ overall: 84, band: "lawyer" });
    expect(out.flags[0]!.nuclear).toBe(true);
    expect(out.flags[0]!.tiers).toEqual([1, 2]);
    expect(out.note).toBeNull();
    expect(out.flags[0]!.headline).toBe("Notice goes to [email removed]");
    expect(out.flags[0]!.excerpt).toBe("Premises: [address removed]");
  });
});
