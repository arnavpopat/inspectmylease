/**
 * What paying actually buys.
 *
 * The decision pass runs for everyone and settles the score; the prose pass
 * runs once, on the first paid view. These tests pin the two things that
 * must both hold: paying changes the words, and paying changes no number.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MemoryClassificationCache, cacheNamespace, createMockClassifier, type AnalysisResult, type Prose } from "@inspectmylease/engine";
import { createApp, type AnalyzeEnvelope } from "../src/app";
import { MemoryStore } from "../src/store";

const HOSTILE = readFileSync(new URL("../../engine/test/fixtures/hostile-lease.txt", import.meta.url), "utf8");
const CONTEXT = { state: "CA", lease_type: "direct", monthly_rent_cents: 240000, deposit_cents: 480000, term_months: 12, tenant_count: 2, already_signed: false };
const BASE = "http://test.local";

type Paid = AnalyzeEnvelope & { analysis: AnalysisResult };

/** Counts model calls so "generated once" can be asserted rather than assumed. */
function countingClassifier() {
  const inner = createMockClassifier();
  let calls = 0;
  return {
    get calls() { return calls; },
    async complete(system: string, user: string, schema?: object) {
      calls++;
      return inner.complete(system, user, schema);
    },
  };
}

function setup(tier: "anon" | "paid") {
  const classifier = countingClassifier();
  const proseCache = new MemoryClassificationCache<Prose>();
  const app = createApp({
    store: new MemoryStore(),
    classifier,
    proseCache,
    proseCacheNamespace: cacheNamespace("mock", "prose"),
    cacheNamespace: cacheNamespace("mock", "decision"),
    tierFor: () => tier,
  });
  return { app, classifier, proseCache };
}

const analyze = (app: ReturnType<typeof createApp>) =>
  app.fetch(new Request(`${BASE}/api/analyze`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: HOSTILE, context: CONTEXT }) }), { ip: "203.0.113.5" });

const read = (app: ReturnType<typeof createApp>, id: string) =>
  app.fetch(new Request(`${BASE}/api/analyze/${id}`), { ip: "203.0.113.5" });

describe("prose arrives at the unlock moment", () => {
  it("a paid read gets model prose; the analysis itself never did", async () => {
    const { app } = setup("paid");
    const created = (await (await analyze(app)).json()) as Paid;

    // The analysis response is the decision pass only: rules' own words.
    expect(created.analysis.flags.every((f) => f.exposure.worst_case_note !== "mock worst case")).toBe(true);

    const body = (await (await read(app, created.analysis.analysis_id)).json()) as Paid;
    expect(body.analysis.flags.length).toBeGreaterThan(0);
    expect(body.analysis.flags.every((f) => f.exposure.worst_case_note === "mock worst case")).toBe(true);
  });

  it("paying buys words and moves no number", async () => {
    const { app } = setup("paid");
    const created = (await (await analyze(app)).json()) as Paid;
    const paid = (await (await read(app, created.analysis.analysis_id)).json()) as Paid;

    expect(paid.analysis.score).toEqual(created.analysis.score);
    expect(paid.analysis.flags.map((f) => f.rule_id)).toEqual(created.analysis.flags.map((f) => f.rule_id));
    expect(paid.analysis.flags.map((f) => f.scoring.normalized)).toEqual(created.analysis.flags.map((f) => f.scoring.normalized));
    expect(paid.analysis.flags.map((f) => f.id)).toEqual(created.analysis.flags.map((f) => f.id));
  });

  it("writes prose once, then serves it from the cache", async () => {
    const { app, classifier, proseCache } = setup("paid");
    const created = (await (await analyze(app)).json()) as Paid;
    const afterAnalyze = classifier.calls;

    await read(app, created.analysis.analysis_id);
    const afterFirstRead = classifier.calls;
    expect(afterFirstRead).toBeGreaterThan(afterAnalyze); // prose was generated
    expect(proseCache.entries.size).toBeGreaterThan(0);

    await read(app, created.analysis.analysis_id);
    await read(app, created.analysis.analysis_id);
    expect(classifier.calls).toBe(afterFirstRead); // and never again
  });

  it("never generates prose for a reader who has not paid", async () => {
    const { app, classifier, proseCache } = setup("anon");
    const created = (await (await analyze(app)).json()) as AnalyzeEnvelope;
    const afterAnalyze = classifier.calls;

    await read(app, created.analysis.analysis_id);
    await read(app, created.analysis.analysis_id);
    // The whole point of the split: a reader who never pays never costs us
    // a sentence of generated prose.
    expect(classifier.calls).toBe(afterAnalyze);
    expect(proseCache.entries.size).toBe(0);
  });

  it("a model that fails after payment costs wording, not the report", async () => {
    // Same stored report, read through an app whose model is down.
    const store = new MemoryStore();
    const working = createApp({ store, classifier: createMockClassifier(), tierFor: () => "paid" });
    const created = (await (await analyze(working)).json()) as Paid;

    const down = createApp({
      store,
      classifier: { async complete(): Promise<string> { throw new Error("down"); } },
      proseCache: new MemoryClassificationCache<Prose>(),
      tierFor: () => "paid",
    });
    const body = (await (await read(down, created.analysis.analysis_id)).json()) as Paid;

    // They have paid. They get the whole report, in the rules' own words.
    expect(body.analysis.flags.length).toBe(created.analysis.flags.length);
    expect(body.analysis.score).toEqual(created.analysis.score);
    expect(body.analysis.flags.every((f) => f.exposure.worst_case_note !== "mock worst case")).toBe(true);
  });
});
