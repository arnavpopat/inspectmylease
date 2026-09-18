import { describe, expect, it } from "vitest";
import { RULES } from "../rules";
import { PATTERNS } from "../patterns";
import { buildExcerpt, MAX_EXCERPT_CHARS, runPatternPass, MATCHERS, UNMATCHABLE_RULES } from "./index";
import { extractDollars, extractGuestDays, extractMultiplier, noticeWindowsByParty } from "./matchers";

const ids = (text: string): string[] => runPatternPass(text).map((c) => c.rule_id);

const CLEAN = `1. RENT. Tenant shall pay $2,400 on the first of each month.

2. TERM. The term is twelve months beginning October 1, 2026.

3. USE. The premises shall be used as a private residence.`;

const INDEMNITY = `14. INDEMNIFICATION.
Tenant shall indemnify, defend and hold Landlord harmless from any and all claims, damages, and expenses, including attorneys' fees, arising out of or related to Tenant's occupancy, regardless of cause.`;

describe("runPatternPass — rule coverage", () => {
  it("every active rule is either matchable or explicitly unmatchable, never both", () => {
    const matchable = new Set(MATCHERS.map((m) => m.rule_id));
    for (const r of RULES) {
      if (!r.active) continue;
      const a = matchable.has(r.rule_id);
      const b = r.rule_id in UNMATCHABLE_RULES;
      expect(a || b, `${r.rule_id} is in neither table`).toBe(true);
      expect(a && b, `${r.rule_id} is in both tables`).toBe(false);
    }
    for (const id of Object.keys(UNMATCHABLE_RULES)) {
      expect(RULES.some((r) => r.rule_id === id), `${id} is not a rule`).toBe(true);
    }
  });

  it("matcher pattern lists agree with the rule table", () => {
    for (const m of MATCHERS) {
      const rule = RULES.find((r) => r.rule_id === m.rule_id)!;
      expect([...m.patterns].sort()).toEqual([...rule.patterns].sort());
    }
  });
});

describe("runPatternPass — behavior", () => {
  it("returns nothing for a clean lease", () => {
    expect(runPatternPass(CLEAN)).toEqual([]);
  });

  it("returns nothing for empty input", () => {
    expect(runPatternPass("")).toEqual([]);
  });

  it("is deterministic", () => {
    const doc = CLEAN + "\n\n" + INDEMNITY;
    expect(runPatternPass(doc)).toEqual(runPatternPass(doc));
  });

  it("surfaces the SCHEMA.md example indemnity clause with the right pattern ids", () => {
    const out = runPatternPass(INDEMNITY);
    const covers = out.find((c) => c.rule_id === "IND_COVERS_LANDLORD_NEGLIGENCE");
    expect(covers).toBeDefined();
    expect(covers!.pattern_ids).toEqual(["P_HOLD_HARMLESS", "P_INDEMNIFY", "P_REGARDLESS_OF_CAUSE"]);
    const defend = runPatternPass("14. Tenant shall defend Landlord against claims arising from Tenant's use.").find((c) => c.rule_id === "IND_DEFEND_UNCAPPED");
    expect(defend).toBeDefined();
    expect(defend!.pattern_ids).toEqual(["P_DEFEND_DUTY"]);
  });

  it("applies §1.5 precedence: IND_COVERS_LANDLORD_NEGLIGENCE suppresses IND_BROAD_SCOPE and IND_ONE_WAY", () => {
    const out = ids(INDEMNITY);
    expect(out).toContain("IND_COVERS_LANDLORD_NEGLIGENCE");
    expect(out).not.toContain("IND_BROAD_SCOPE");
    expect(out).not.toContain("IND_ONE_WAY");
    expect(out).not.toContain("IND_DEFEND_UNCAPPED");
  });

  it("lets IND_BROAD_SCOPE and IND_ONE_WAY through when the winner does not fire", () => {
    const doc = "14. Tenant shall indemnify and hold Landlord harmless from any and all claims arising from Tenant's use.";
    const out = ids(doc);
    expect(out).toContain("IND_BROAD_SCOPE");
    expect(out).toContain("IND_ONE_WAY");
    expect(out).not.toContain("IND_COVERS_LANDLORD_NEGLIGENCE");
  });

  it("IND_ONE_WAY does not fire when the document has a reciprocal indemnity", () => {
    const doc = "14. Tenant shall indemnify Landlord for Tenant's negligence.\n\n15. Landlord shall indemnify Tenant for Landlord's negligence.";
    expect(ids(doc)).not.toContain("IND_ONE_WAY");
  });

  it("applies precedence for WAIVE_HABITABILITY over MAINT_AS_IS on the same clause", () => {
    const doc = "9. Tenant accepts the premises as-is and waives any implied warranty of habitability.";
    const out = ids(doc);
    expect(out).toContain("WAIVE_HABITABILITY");
    expect(out).not.toContain("MAINT_AS_IS");
  });

  it("applies precedence for DEP_NONREFUNDABLE_LABELED_DEPOSIT over DEP_AUTO_DEDUCTION", () => {
    const doc = "5. The security deposit is non-refundable. A carpet cleaning fee shall be deducted at move-out.";
    const out = ids(doc);
    expect(out).toContain("DEP_NONREFUNDABLE_LABELED_DEPOSIT");
    expect(out).not.toContain("DEP_AUTO_DEDUCTION");
  });

  it("keeps different rules on the same span (§1.4)", () => {
    const doc = "18. Tenant waives trial by jury and agrees to binding arbitration of all disputes.";
    const out = ids(doc);
    expect(out).toContain("DISP_JURY_WAIVER");
    expect(out).toContain("DISP_ARBITRATION_MANDATORY");
  });

  it("collapses the same rule to one candidate per clause even with repeated matches", () => {
    const doc = "20. Tenant waives notice. Tenant further waives any demand and waives the right to cure.";
    expect(ids(doc).filter((r) => r === "NUC_WAIVE_NOTICE_CURE")).toHaveLength(1);
  });

  it("emits document-wide absence rules once, from the densest deposit clause", () => {
    const doc = "1. A security deposit of $4,800 is due at signing.\n\n5. SECURITY DEPOSIT. The security deposit secures Tenant's obligations. The security deposit may be applied to unpaid rent.\n\n9. Pets require an additional security deposit.";
    const out = runPatternPass(doc);
    const dep = out.filter((c) => c.rule_id === "DEP_NO_RETURN_DEADLINE");
    expect(dep).toHaveLength(1);
    expect(dep[0]!.excerpt.startsWith("5. SECURITY DEPOSIT.")).toBe(true);
  });

  it("does not flag a missing return deadline when one exists anywhere in the document", () => {
    const doc = "5. A security deposit is required.\n\n22. Landlord shall return the deposit within 21 days after move-out with an itemized statement.";
    const out = ids(doc);
    expect(out).not.toContain("DEP_NO_RETURN_DEADLINE");
    expect(out).not.toContain("DEP_NO_ITEMIZATION");
  });

  it("parses the notice window for RENEW_AUTO_WITH_WINDOW", () => {
    const yes = "24. This lease shall automatically renew unless either party gives 60 days written notice.";
    const no = "24. This lease shall automatically renew unless either party gives 30 days written notice.";
    expect(ids(yes)).toContain("RENEW_AUTO_WITH_WINDOW");
    expect(ids(no)).not.toContain("RENEW_AUTO_WITH_WINDOW");
  });

  it("parses guest thresholds for USE_GUEST_BECOMES_OCCUPANT", () => {
    const yes = "8. Guests may not remain more than 7 consecutive days without consent.";
    const no = "8. Guests may not remain more than 30 consecutive days without consent.";
    expect(ids(yes)).toContain("USE_GUEST_BECOMES_OCCUPANT");
    expect(ids(no)).not.toContain("USE_GUEST_BECOMES_OCCUPANT");
  });

  it("reads guest limits written as words, and with a word between the number and the unit", () => {
    // Both sentences are from real leases and were missed before 2026-09-16.
    const spelled = "9. GUESTS. No guest may stay at the Premises for more than seven consecutive days or more than fourteen total days in any calendar year without Landlord's prior written approval.";
    expect(ids(spelled)).toContain("USE_GUEST_BECOMES_OCCUPANT");
    // 14 nights for a whole year is far tighter than 14 consecutive days.
    const yearly = "9. You may have overnight guests for no more than 14 total nights in a 12-month period.";
    expect(ids(yearly)).toContain("USE_GUEST_BECOMES_OCCUPANT");
    // A generous per-stay limit still does not fire.
    const generous = "9. No guest may stay for more than thirty consecutive days.";
    expect(ids(generous)).not.toContain("USE_GUEST_BECOMES_OCCUPANT");
    // Nor does a generous yearly allowance.
    expect(ids("9. Guests may stay up to 60 total nights per year.")).not.toContain("USE_GUEST_BECOMES_OCCUPANT");
  });

  it("flags a per-night guest fee", () => {
    const fee = "10. Tenant shall pay a $200 per-night guest fee for any guest who remains beyond the permitted period without written approval.";
    expect(ids(fee)).toContain("USE_GUEST_FEE");
    expect(ids("10. Rent is due on the first of the month.")).not.toContain("USE_GUEST_FEE");
  });

  it("parses holdover multipliers", () => {
    expect(ids("30. Holdover rent shall be 200% of the monthly rent.")).toContain("TERM_HOLDOVER_PENALTY");
    expect(ids("30. Holdover rent shall be 110% of the monthly rent.")).not.toContain("TERM_HOLDOVER_PENALTY");
    expect(ids("30. In the event of holdover, rent shall be $150 per day.")).toContain("TERM_HOLDOVER_PENALTY");
  });

  it("parses insurance minimums", () => {
    expect(ids("16. Tenant shall carry liability insurance of not less than $1,000,000.")).toContain("INS_LIMITS_EXCESSIVE");
    expect(ids("16. Tenant shall carry liability insurance of not less than $300,000.")).not.toContain("INS_LIMITS_EXCESSIVE");
  });

  it("attributes asymmetric notice windows", () => {
    const doc = "24. Tenant must give 60 days written notice to vacate. Landlord may terminate with 30 days notice.";
    expect(ids(doc)).toContain("RENEW_NOTICE_ASYMMETRIC");
    const even = "24. Tenant must give 30 days written notice to vacate. Landlord may terminate with 30 days notice.";
    expect(ids(even)).not.toContain("RENEW_NOTICE_ASYMMETRIC");
  });

  it("a waiver of notice that preserves what the law requires does not fire", () => {
    const carved = "36. NOTICE. Except when notice or demand is required by statute, you waive any notice and demand for performance from us if you default.";
    expect(ids(carved)).not.toContain("NUC_WAIVE_NOTICE_CURE");
    const bare = "36. NOTICE. You waive all notice, demand, and right to cure upon any default.";
    expect(ids(bare)).toContain("NUC_WAIVE_NOTICE_CURE");
  });

  it("does not fire on a landlord anti-waiver clause or a rent-waiver heading", () => {
    const antiWaiver = "5. Our complying with any oral request doesn't waive the strict requirement for written notices under this Lease Contract.";
    expect(ids(antiWaiver)).not.toContain("NUC_WAIVE_NOTICE_CURE");
    const rentWaiver = "7. Rent Waiver: Notice will state the amount of rent waived and that no rent is due for the final months.";
    expect(ids(rentWaiver)).not.toContain("NUC_WAIVE_NOTICE_CURE");
  });

  it("re-let liability splits on whether the clause ends when the unit is re-rented", () => {
    const open = "12. If Tenant vacates early, Tenant remains liable for rent until a new tenant takes possession or the term ends, whichever is later, and Landlord has no duty to re-let.";
    expect(ids(open)).toContain("TERM_RELET_LIABILITY");
    expect(ids(open)).not.toContain("TERM_RELET_MITIGATED");
    const mitigated = "12. Despite termination, you remain liable for rent through the end of the term or the date the dwelling is re-rented to a new occupant, whichever comes first.";
    expect(ids(mitigated)).toContain("TERM_RELET_MITIGATED");
    expect(ids(mitigated)).not.toContain("TERM_RELET_LIABILITY");
    const buyout = "3. If you are not in good standing you are responsible for all rents through the balance of the term less any mitigation. You may choose to terminate early; if we agree upon a buy-out amount you are no longer responsible for rent, and we can re-rent the apartment.";
    expect(ids(buyout)).toContain("TERM_RELET_MITIGATED");
  });

  it("surfaces nuclear clauses", () => {
    expect(ids("31. Tenant hereby confesses judgment in favor of Landlord.")).toContain("NUC_CONFESSION_JUDGMENT");
    expect(ids("31. Upon default the entire remaining balance of rent shall become due and payable immediately.")).toContain("NUC_RENT_ACCELERATION");
    expect(ids("31. Landlord may change the locks upon any default.")).toContain("NUC_SELF_HELP_EVICTION");
  });

  it("emits both TERM_LIQUIDATED candidates for later fee-vs-rent resolution", () => {
    const out = ids("12. An early termination fee of three months' rent applies.");
    expect(out).toContain("TERM_LIQUIDATED_EXCESSIVE");
    expect(out).toContain("TERM_LIQUIDATED_STANDARD");
  });

  it("is sorted by original span start", () => {
    const doc = "1. Tenant waives trial by jury.\n\n2. Tenant hereby confesses judgment.\n\n3. Landlord may change the locks.";
    const out = runPatternPass(doc);
    for (let i = 1; i < out.length; i++) expect(out[i]!.span.start).toBeGreaterThanOrEqual(out[i - 1]!.span.start);
  });
});

describe("runPatternPass — spans and excerpts map to the original", () => {
  it("spans point at the original text, including hyphenated line breaks and collapsed whitespace", () => {
    const doc = "Page 1\n13. Tenant   shall\n  indem-\nnify and hold\r\nLandlord harmless regardless of   cause.\nPage 1\f14. Other.\nPage 2";
    const out = runPatternPass(doc);
    const c = out.find((x) => x.rule_id === "IND_COVERS_LANDLORD_NEGLIGENCE")!;
    expect(c).toBeDefined();
    const original = doc.slice(c.span.start, c.span.end);
    expect(original.startsWith("13. Tenant")).toBe(true);
    expect(original.endsWith("cause.")).toBe(true);
    expect(original).toContain("indem-\nnify");
    expect(c.span.page).toBe(1);
    expect(c.excerpt).toBe("13. Tenant shall indemnify and hold Landlord harmless regardless of cause.");
    expect(c.pattern_ids).toEqual(["P_HOLD_HARMLESS", "P_INDEMNIFY", "P_REGARDLESS_OF_CAUSE"]);
  });

  it("reports page numbers from form feeds and null without them", () => {
    const paged = "1. A.\f2. B.\f3. Tenant hereby confesses judgment.";
    expect(runPatternPass(paged)[0]!.span.page).toBe(3);
    expect(runPatternPass("3. Tenant hereby confesses judgment.")[0]!.span.page).toBeNull();
  });

  it("excerpts never exceed the cap", () => {
    const filler = "This sentence is neutral filler that says nothing risky at all. ";
    const doc = "19. " + filler.repeat(10) + "Tenant waives trial by jury. " + filler.repeat(10);
    const out = runPatternPass(doc);
    const c = out.find((x) => x.rule_id === "DISP_JURY_WAIVER")!;
    expect(c.excerpt.length).toBeLessThanOrEqual(MAX_EXCERPT_CHARS);
    expect(c.excerpt).toContain("Tenant waives trial by jury.");
    expect(c.excerpt.startsWith("…")).toBe(true);
    expect(c.excerpt.endsWith("…")).toBe(true);
  });
});

describe("buildExcerpt", () => {
  it("returns the whole window when it fits", () => {
    const w = "One. Two. Three.";
    expect(buildExcerpt(w, 5)).toBe(w);
  });

  it("keeps the matched sentence and as much leading context as fits, ellipsized at sentence boundaries", () => {
    const s = "Sentence number N of the clause text goes here. "; // 48 chars
    const w = Array.from({ length: 12 }, (_, i) => s.replace("N", String(i))).join("").trim();
    const anchor = w.indexOf("number 9");
    const ex = buildExcerpt(w, anchor);
    expect(ex.length).toBeLessThanOrEqual(MAX_EXCERPT_CHARS);
    expect(ex.endsWith("goes here.…")).toBe(true);
    expect(ex.startsWith("…Sentence number")).toBe(true);
    expect(ex).toContain("number 9");
    expect(ex).not.toContain("number 10");
    expect(ex).toContain("number 2");
    expect(ex).not.toContain("number 1 ");
  });

  it("cuts a single over-long sentence at a word boundary", () => {
    const w = "word ".repeat(120).trim() + ".";
    const ex = buildExcerpt(w, 10);
    expect(ex.length).toBeLessThanOrEqual(MAX_EXCERPT_CHARS);
    expect(ex.endsWith("word…")).toBe(true);
  });
});

describe("numeric helpers", () => {
  it("extractDollars handles commas, suffixes, and cents", () => {
    expect(extractDollars("$1,000,000 or $500k or $2.5 or $1M")).toEqual([1_000_000, 500_000, 2, 1_000_000]);
  });
  it("extractGuestDays reads digits and number words", () => {
    expect(extractGuestDays("guests may stay 7 consecutive days")).toEqual([7]);
    expect(extractGuestDays("no guest may stay more than seven consecutive days or fourteen total days")).toEqual([7, 14]);
    expect(extractGuestDays("rent is due in 5 days")).toEqual([]);
    expect(extractGuestDays("overnight guests for no more than 14 total nights")).toEqual([14]);
  });
  it("extractMultiplier reads percents, times, and words", () => {
    expect(extractMultiplier("150% of rent")).toBe(1.5);
    expect(extractMultiplier("2x the monthly rent")).toBe(2);
    expect(extractMultiplier("one and one-half times")).toBe(1.5);
    expect(extractMultiplier("double the rent")).toBe(2);
    expect(extractMultiplier("$150 per day")).toBeNull();
  });
  it("noticeWindowsByParty attributes by nearest party", () => {
    expect(noticeWindowsByParty("Tenant shall give 60 days notice. Landlord shall give 30 days notice.")).toEqual({ tenant: 60, landlord: 30 });
    expect(noticeWindowsByParty("Either party may give 30 days notice.")).toEqual({ tenant: null, landlord: null });
  });
  it("every primitive is case-insensitive and non-global", () => {
    for (const re of Object.values(PATTERNS)) {
      expect(re.flags).toContain("i");
      expect(re.flags).not.toContain("g");
    }
  });
});
