import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createMockClassifier } from "./classify/mock";
import { ExtractionError } from "./extract";
import { UUID_V7 } from "./ids";
import { discardSource, runAnalysis, type ProgressStep } from "./pipeline";
import type { LeaseContext } from "./types";

const CLEAN = readFileSync(new URL("../test/fixtures/clean-lease.txt", import.meta.url), "utf8");
const HOSTILE = readFileSync(new URL("../test/fixtures/hostile-lease.txt", import.meta.url), "utf8");
const ctx: LeaseContext = { state: "CA", city: null, lease_type: "direct", monthly_rent_cents: 240_000, deposit_cents: 480_000, term_months: 12, tenant_count: 2, already_signed: false, move_in_date: null };

describe("runAnalysis", () => {
  it("emits the four named steps in order with a classifier, three without", async () => {
    const withModel: ProgressStep[] = [];
    await runAnalysis({ source: { kind: "text", text: HOSTILE }, context: ctx, master_lease_attached: false, classifier: createMockClassifier(), onProgress: (s) => withModel.push(s) });
    expect(withModel).toEqual(["extracting", "scanning", "classifying", "scoring"]);
    const without: ProgressStep[] = [];
    const out = await runAnalysis({ source: { kind: "text", text: HOSTILE }, context: ctx, master_lease_attached: false, classifier: null, onProgress: (s) => without.push(s) });
    expect(without).toEqual(["extracting", "scanning", "scoring"]);
    expect(out.classification_mode).toBe("pattern_only");
  });

  it("returns a complete AnalysisResult whose score matches the golden path", async () => {
    const out = await runAnalysis({ source: { kind: "text", text: HOSTILE }, context: ctx, master_lease_attached: false, classifier: null });
    expect(out.result.analysis_id).toMatch(UUID_V7);
    expect(out.result.document.extraction_method).toBe("pasted_text");
    expect(out.result.score.band).toBe("lawyer");
    expect(out.result.flags.length).toBe(25); // IND_DEFEND_UNCAPPED now yields to IND_COVERS_LANDLORD_NEGLIGENCE on the same clause
    expect(out.result.summary.negotiation_email).toContain("1. ");
  });

  it("propagates extraction errors instead of returning an empty analysis", async () => {
    await expect(runAnalysis({ source: { kind: "text", text: "   " }, context: ctx, master_lease_attached: false, classifier: null })).rejects.toBeInstanceOf(ExtractionError);
  });

  it("sets master_lease_attached from the caller, not the document", async () => {
    const out = await runAnalysis({ source: { kind: "text", text: CLEAN }, context: ctx, master_lease_attached: true, classifier: null });
    expect(out.result.document.master_lease_attached).toBe(true);
  });

  it("discardSource zeroes the buffer", () => {
    const b = new Uint8Array([1, 2, 3]);
    discardSource(b);
    expect([...b]).toEqual([0, 0, 0]);
  });
});
