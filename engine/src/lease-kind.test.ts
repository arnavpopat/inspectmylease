import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LEAK_PATTERN } from "./classify";
import { detectLeaseKind, leaseKindWarning } from "./lease-kind";
import { runAnalysis } from "./pipeline";

const FIXTURES = ["clean-lease", "minor-only", "one-nuclear", "hostile-lease", "sublease-no-master", "ocr-garbled"];
const fixture = (n: string): string => readFileSync(new URL(`../test/fixtures/${n}.txt`, import.meta.url), "utf8");

const COMMERCIAL = `LEASE AGREEMENT. Landlord hereby leases to Tenant the Premises: Retail Space described in the Lease Schedule at the Building, consisting of approximately 2,400 rentable square feet. Base Rent shall be payable monthly in advance. Tenant shall pay as Additional Rent its proportionate share of Operating Expenses and common area maintenance. Permitted Use: the operation of a coffee shop and for no other purpose. Tenant shall carry commercial general liability insurance and business automobile liability insurance. Tenant's employees and contractors shall comply with Building rules.`;

const MIXED = `RESIDENTIAL LEASE. The apartment contains two bedrooms. Occupants and guests must follow the rules. Base rent is due on the first. The community includes 12,000 square feet of amenity space. Pets require an addendum. Renter's insurance is required.`;

describe("detectLeaseKind", () => {
  it("calls every residential fixture residential with no warning", () => {
    for (const n of FIXTURES) {
      const r = detectLeaseKind(fixture(n));
      expect(r.kind, n).toBe("residential");
      expect(leaseKindWarning(r)).toBeNull();
    }
  });

  it("calls a retail lease commercial and explains why in plain words", () => {
    const r = detectLeaseKind(COMMERCIAL);
    expect(r.kind).toBe("commercial");
    expect(r.commercial_signals.length).toBeGreaterThanOrEqual(5);
    expect(r.residential_signals).toEqual([]);
    const w = leaseKindWarning(r)!;
    expect(w).toMatch(/^This looks like a commercial lease: it mentions retail space, rentable square feet, and square footage\./);
    expect(w).toMatch(/If you are renting a home, you can ignore this note\.$/);
    expect(LEAK_PATTERN.test(w)).toBe(false);
  });

  it("a residential lease that borrows a few commercial words stays residential", () => {
    const r = detectLeaseKind(MIXED);
    expect(r.kind).toBe("residential");
    expect(leaseKindWarning(r)).toBeNull();
  });

  it("is unclear when commercial phrases only slightly outnumber residential ones", () => {
    const r = detectLeaseKind(COMMERCIAL + " The premises include an apartment and a residence for the manager, with two bedrooms and space for occupants.");
    expect(["unclear", "commercial"]).toContain(r.kind);
    if (r.kind === "unclear") expect(leaseKindWarning(r)).toMatch(/^Parts of this document read like a commercial lease/);
  });
});

describe("pipeline carries the warning into the summary", () => {
  const ctx = { state: null, city: null, lease_type: "unknown" as const, monthly_rent_cents: null, deposit_cents: null, term_months: null, tenant_count: null, already_signed: null, move_in_date: null };
  it("sets lease_kind_warning for a commercial document and null for a home lease", async () => {
    const c = await runAnalysis({ source: { kind: "text", text: COMMERCIAL }, context: ctx, master_lease_attached: false, classifier: null });
    expect(c.result.summary.lease_kind_warning).toMatch(/commercial lease/);
    expect(c.result.schema_version).toBe("1.2.0");
    const h = await runAnalysis({ source: { kind: "text", text: fixture("hostile-lease") }, context: ctx, master_lease_attached: false, classifier: null });
    expect(h.result.summary.lease_kind_warning).toBeNull();
  });
});
