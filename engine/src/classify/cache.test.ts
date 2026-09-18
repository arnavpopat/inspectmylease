import { describe, expect, it } from "vitest";
import { analyzeDocument } from "../analyze";
import { MemoryClassificationCache, cacheKey, cacheNamespace, classifyCandidates, writeProse, writeProseForFlags, DECISION_FINGERPRINT, type ClassificationOutcome, type ClassificationRequest, type Classifier, type Prose } from "./index";
import { mockDecision, mockProse } from "./mock";
import type { Candidate } from "../pattern-pass";
import type { LeaseContext } from "../types";

const ctx: LeaseContext = {
  state: null, city: null, lease_type: "direct", monthly_rent_cents: 240_000, deposit_cents: 480_000,
  term_months: 12, tenant_count: 2, already_signed: false, move_in_date: null,
};
const DOC = { master_lease_attached: false };
const TEXT = [
  "14. INDEMNITY. Tenant shall indemnify and hold Landlord harmless from any and all claims.",
  "18. JURY. Tenant waives trial by jury in any action.",
  "7. ENTRY. Landlord may enter the premises at any time without notice.",
].join("\n\n");

/** A classifier whose confirm/reject decision flips on each call, standing in for real run-to-run variance. */
function flakyClassifier(): Classifier & { calls: number; spansSeen: number } {
  const c = {
    calls: 0,
    spansSeen: 0,
    async complete(_s: string, user: string) {
      const batch = JSON.parse(user) as ClassificationRequest[];
      c.calls++;
      c.spansSeen += batch.length;
      const flip = c.calls % 2 === 0;
      return JSON.stringify(batch.map((r) => mockDecision(r, { confirmed: !flip, ...(flip ? { classification: "not_applicable" } : {}) })));
    },
  };
  return c;
}

describe("cacheKey", () => {
  it("is content-addressed: same rule and clause, same key", () => {
    const ns = cacheNamespace("claude-sonnet-4-6");
    expect(cacheKey(ns, "IND_ONE_WAY", "Tenant shall indemnify Landlord.")).toBe(
      cacheKey(ns, "IND_ONE_WAY", "…tenant  shall\nindemnify landlord.…"),
    );
  });

  it("separates by rule, by clause, by model, and by prompt version", () => {
    const a = cacheNamespace("claude-sonnet-4-6");
    const b = cacheNamespace("claude-opus-5");
    const k = cacheKey(a, "IND_ONE_WAY", "x");
    expect(cacheKey(a, "IND_BROAD_SCOPE", "x")).not.toBe(k);
    expect(cacheKey(a, "IND_ONE_WAY", "y")).not.toBe(k);
    expect(cacheKey(b, "IND_ONE_WAY", "x")).not.toBe(k);
    expect(a).toContain(DECISION_FINGERPRINT);
    expect(DECISION_FINGERPRINT).toMatch(/^[0-9a-f]{8}$/);
  });

  it("cannot be confused by a separator inside a field", () => {
    const ns = "m/1";
    expect(cacheKey(ns, "A", "B C")).not.toBe(cacheKey(ns, "A B", "C"));
  });
});

const JURY_CANDS: Candidate[] = [{ rule_id: "DISP_JURY_WAIVER", span: { start: 0, end: 40, page: null }, excerpt: "a", pattern_ids: [] }];

/** The decision pass having confirmed the one candidate above. */
const confirmedDecisions = (): Map<string, ClassificationOutcome> =>
  new Map([["DISP_JURY_WAIVER:0", { kind: "classified", classification: mockDecision({ index: 0, rule_id: "DISP_JURY_WAIVER", rule_note: "", context_before: "", span: "", context_after: "" }) } as ClassificationOutcome]]);

describe("classification cache", () => {
  it("makes a second analysis of the same lease byte-identical, despite a model that flips", async () => {
    const classifier = flakyClassifier();
    const cache = new MemoryClassificationCache();
    const run = () => analyzeDocument({ text: TEXT, context: ctx, document: DOC, classifier, cache });

    const first = await run();
    const spansAfterFirst = classifier.spansSeen;
    const second = await run();

    // Nothing was asked again, so the answer cannot drift.
    expect(classifier.spansSeen).toBe(spansAfterFirst);
    expect(JSON.stringify(second.flags)).toBe(JSON.stringify(first.flags));
    expect(second.score).toEqual(first.score);
  });

  it("without a cache, the same flaky model produces a different result", async () => {
    const classifier = flakyClassifier();
    const run = () => analyzeDocument({ text: TEXT, context: ctx, document: DOC, classifier });
    const first = await run();
    const second = await run();
    expect(second.flags.length).not.toBe(first.flags.length);
  });

  it("only sends the clauses it has not seen before", async () => {
    const cache = new MemoryClassificationCache();
    const seen: string[] = [];
    const classifier: Classifier = {
      async complete(_s, user) {
        const batch = JSON.parse(user) as ClassificationRequest[];
        for (const r of batch) seen.push(r.rule_id);
        return JSON.stringify(batch.map((r) => mockDecision(r)));
      },
    };
    await analyzeDocument({ text: TEXT, context: ctx, document: DOC, classifier, cache });
    const firstPass = seen.length;
    expect(firstPass).toBeGreaterThan(0);

    // One new clause appended; only that one should reach the model.
    const longer = TEXT + "\n\n31. Tenant hereby confesses judgment for all sums due.";
    seen.length = 0;
    await analyzeDocument({ text: longer, context: ctx, document: DOC, classifier, cache });
    expect(seen).toEqual(["NUC_CONFESSION_JUDGMENT"]);
  });

  it("reports hits and misses", async () => {
    const cache = new MemoryClassificationCache();
    const classifier: Classifier = {
      async complete(_s, user) {
        const batch = JSON.parse(user) as ClassificationRequest[];
        return JSON.stringify(batch.map((r) => mockDecision(r)));
      },
    };
    const cands: Candidate[] = [
      { rule_id: "DISP_JURY_WAIVER", span: { start: 0, end: 40, page: null }, excerpt: "a", pattern_ids: [] },
      { rule_id: "DISP_CLASS_WAIVER", span: { start: 50, end: 90, page: null }, excerpt: "b", pattern_ids: [] },
    ];
    const stats: { hits: number; misses: number }[] = [];
    await classifyCandidates(cands, "x".repeat(200), classifier, { cache, onCache: (i) => stats.push(i) });
    await classifyCandidates(cands, "x".repeat(200), classifier, { cache, onCache: (i) => stats.push(i) });
    expect(stats).toEqual([{ hits: 0, misses: 2 }, { hits: 2, misses: 0 }]);
  });

  it("re-checks cached prose against the leak guard, so tightening it later is safe", async () => {
    const cache = new MemoryClassificationCache<Prose>();
    const ns = cacheNamespace("test", "prose");
    const req = { index: 0, rule_id: "DISP_JURY_WAIVER" as const, rule_note: "", context_before: "", span: "", context_after: "" };
    const leaky: Prose = { ...mockProse(req), why_it_matters: "A court may find this violates state law." };
    await cache.set(cacheKey(ns, "DISP_JURY_WAIVER", "a"), leaky);
    const never: Classifier = { async complete() { throw new Error("should not be called"); } };
    const out = await writeProse(JURY_CANDS, "x".repeat(200), confirmedDecisions(), never, { cache, cacheNamespace: ns });
    // Not served, and not re-asked: the flag keeps its template wording.
    expect(out.has("DISP_JURY_WAIVER:0")).toBe(false);
  });

  it("stores guard-tripping prose, so it is not re-asked on every unlock", async () => {
    const cache = new MemoryClassificationCache<Prose>();
    let calls = 0;
    const classifier: Classifier = {
      async complete(_s, user) {
        calls++;
        const batch = JSON.parse(user) as ClassificationRequest[];
        return JSON.stringify(batch.map((r) => mockProse(r, { plain_english: "This term is void." })));
      },
    };
    const first = await writeProse(JURY_CANDS, "x".repeat(200), confirmedDecisions(), classifier, { cache });
    const second = await writeProse(JURY_CANDS, "x".repeat(200), confirmedDecisions(), classifier, { cache });
    expect(calls).toBe(1);
    expect(second).toEqual(first);
    expect(first.has("DISP_JURY_WAIVER:0")).toBe(false);
  });

  it("never asks for prose about a clause the decision pass rejected", async () => {
    // Prose nobody will read is three quarters of the output bill.
    const asked: string[] = [];
    const classifier: Classifier = {
      async complete(_s, user) {
        const batch = JSON.parse(user) as ClassificationRequest[];
        for (const r of batch) asked.push(r.rule_id);
        return JSON.stringify(batch.map((r) => mockProse(r)));
      },
    };
    const rejected = new Map(confirmedDecisions());
    rejected.set("DISP_JURY_WAIVER:0", { kind: "classified", classification: { ...mockDecision({ index: 0, rule_id: "DISP_JURY_WAIVER", rule_note: "", context_before: "", span: "", context_after: "" }), confirmed: false } });
    const out = await writeProse(JURY_CANDS, "x".repeat(200), rejected, classifier, {});
    expect(asked).toEqual([]);
    expect(out.size).toBe(0);
  });

  it("writes the guard-tripping answer to the cache rather than dropping it", async () => {
    const cache = new MemoryClassificationCache<Prose>();
    const classifier: Classifier = {
      async complete(_s, user) {
        const batch = JSON.parse(user) as ClassificationRequest[];
        return JSON.stringify(batch.map((r) => mockProse(r, { plain_english: "This term is void." })));
      },
    };
    const out = await writeProse(JURY_CANDS, "x".repeat(200), confirmedDecisions(), classifier, { cache });
    // Stored, so it is asked once and never again; withheld, so it is never shown.
    expect(cache.entries.size).toBe(1);
    expect(out.has("DISP_JURY_WAIVER:0")).toBe(false);
  });
});

describe("the prose pass at the unlock moment", () => {
  const STORED = [{ rule_id: "DISP_JURY_WAIVER", excerpt: "Tenant waives trial by jury in any action.", span: { start: 0 } }];

  it("writes from the stored excerpt alone, because the lease itself is gone", async () => {
    let sent: ClassificationRequest[] = [];
    const classifier: Classifier = {
      async complete(_s, user) {
        sent = JSON.parse(user) as ClassificationRequest[];
        return JSON.stringify(sent.map((r) => mockProse(r)));
      },
    };
    const out = await writeProseForFlags(STORED, classifier);
    // No document to take context from, and the prompt says so.
    expect(sent[0]).toMatchObject({ context_before: "", context_after: "", span: STORED[0]!.excerpt });
    expect(out.get("DISP_JURY_WAIVER:0")).toBeDefined();
  });

  it("tells the model what was already decided, when the decision is still cached", async () => {
    const decisions = new MemoryClassificationCache();
    const ns = cacheNamespace("test", "decision");
    const decision = mockDecision({ index: 0, rule_id: "DISP_JURY_WAIVER", rule_note: "", context_before: "", span: "", context_after: "" });
    await decisions.set(cacheKey(ns, "DISP_JURY_WAIVER", STORED[0]!.excerpt), decision);

    let sent: { decided?: unknown }[] = [];
    const classifier: Classifier = {
      async complete(_s, user) {
        sent = JSON.parse(user) as { decided?: unknown }[];
        return JSON.stringify((sent as ClassificationRequest[]).map((r) => mockProse(r)));
      },
    };
    await writeProseForFlags(STORED, classifier, { decisions, decisionNamespace: ns });
    expect(sent[0]!.decided).toMatchObject({ one_way: decision.one_way, has_cap: decision.has_cap });
  });

  it("omits the hint on a cache miss rather than failing", async () => {
    let sent: { decided?: unknown }[] = [];
    const classifier: Classifier = {
      async complete(_s, user) {
        sent = JSON.parse(user) as { decided?: unknown }[];
        return JSON.stringify((sent as ClassificationRequest[]).map((r) => mockProse(r)));
      },
    };
    const out = await writeProseForFlags(STORED, classifier, { decisions: new MemoryClassificationCache() });
    expect(sent[0]!.decided).toBeUndefined();
    expect(out.size).toBe(1);
  });

  it("a model failure after payment costs wording, not the report", async () => {
    const down: Classifier = { async complete() { throw new Error("down"); } };
    await expect(writeProseForFlags(STORED, down)).resolves.toEqual(new Map());
  });
});
