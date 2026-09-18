/**
 * The whole pipeline, model included, with zero real API calls.
 *
 * Two layers are exercised:
 *   1. The real SDK-facing client code (`createAnthropicClassifier`) against
 *      a fake SDK client, with `fetch` trapped so any network attempt fails
 *      the test.
 *   2. The offline `createMockClassifier` across every fixture.
 * Every flag and score is checked against the SCHEMA.md shape.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { analyzeDocument, writeReportProse } from "../src/analyze";
import { createAnthropicClassifier, DEFAULT_MODEL } from "../src/classify/anthropic";
import { createFakeAnthropicClient, createMockClassifier, fakeMessage, mockAnswer } from "../src/classify/mock";
import { LEAK_PATTERN } from "../src/classify";
import { CATEGORIES } from "../src/scoring";
import type { Flag, LeaseContext, ScoreResult } from "../src/types";

const FIXTURES = ["clean-lease", "minor-only", "one-nuclear", "hostile-lease", "sublease-no-master", "ocr-garbled"] as const;
const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}.txt`, import.meta.url), "utf8");

const DIRECT: LeaseContext = {
  state: "CA", city: "San Diego", lease_type: "direct", monthly_rent_cents: 240_000, deposit_cents: 480_000,
  term_months: 12, tenant_count: 2, already_signed: false, move_in_date: "2026-10-01",
};
const SUBLEASE: LeaseContext = { ...DIRECT, lease_type: "sublease", monthly_rent_cents: 200_000, deposit_cents: 200_000, term_months: 6, tenant_count: 1 };
const contextFor = (name: string): LeaseContext => (name === "sublease-no-master" ? SUBLEASE : DIRECT);

// ---------------------------------------------------------------------------
// Network trap: any fetch during these tests is a failure.
// ---------------------------------------------------------------------------

let fetchCalls = 0;
const realFetch = globalThis.fetch;
beforeEach(() => {
  fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls++;
    throw new Error("network call attempted during an offline test");
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

// ---------------------------------------------------------------------------
// SCHEMA.md shape checks
// ---------------------------------------------------------------------------

const isInt = (n: unknown): boolean => typeof n === "number" && Number.isInteger(n);

function assertValidFlag(f: Flag): void {
  expect(f.id).toMatch(/^[0-9a-f]{16}$/);
  expect(typeof f.rule_id).toBe("string");
  expect(CATEGORIES).toContain(f.category);
  expect([1, 2, 3, 4]).toContain(f.tier);
  expect(typeof f.nuclear).toBe("boolean");
  expect(f.excerpt.length).toBeGreaterThan(0);
  expect(f.excerpt.length).toBeLessThanOrEqual(400);
  expect(f.span.end).toBeGreaterThan(f.span.start);
  expect(f.span.page === null || isInt(f.span.page)).toBe(true);

  expect(f.headline.length).toBeGreaterThan(0);
  expect(f.headline.length).toBeLessThanOrEqual(60);
  expect(f.plain_english.length).toBeGreaterThan(0);
  expect(f.why_it_matters.length).toBeGreaterThan(0);
  for (const s of [f.headline, f.plain_english, f.why_it_matters, f.exposure.worst_case_note, f.deviation.norm_note, f.redline.ask]) {
    expect(LEAK_PATTERN.test(s), s).toBe(false);
  }

  expect(["deposit", "monthly_rent", "remaining_term", "fixed_fee", "uncapped", "non_monetary"]).toContain(f.exposure.basis);
  expect(f.exposure.multiple_of_rent === null || typeof f.exposure.multiple_of_rent === "number").toBe(true);
  expect(f.exposure.amount_cents === null || isInt(f.exposure.amount_cents)).toBe(true);
  if (f.exposure.is_uncapped) expect(f.scoring.severity).toBe(5);

  expect([1, 2, 3, 4, 5]).toContain(f.scoring.severity);
  expect(f.scoring.likelihood).toBeGreaterThan(0);
  expect(f.scoring.likelihood).toBeLessThanOrEqual(1);
  expect([1, 1.25, 1.5]).toContain(f.scoring.asymmetry);
  expect(isInt(f.scoring.normalized)).toBe(true);
  expect(f.scoring.normalized).toBeGreaterThanOrEqual(0);
  expect(f.scoring.normalized).toBeLessThanOrEqual(100);
  expect(["standard", "negotiate", "significant", "lawyer"]).toContain(f.scoring.band);
  expect(Object.keys(f.scoring).sort()).toEqual(["asymmetry", "band", "likelihood", "normalized", "raw", "severity"]);

  expect(["standard", "uncommon", "aggressive", "rare"]).toContain(f.deviation.status);
  expect(["strike", "replace", "add_carveout", "add_cap", "request_disclosure", "negotiate"]).toContain(f.redline.action);
  expect(f.redline.ask).not.toMatch(/\{(rent|deposit|state)\}/);
  expect(["pattern", "pattern_llm"]).toContain(f.detection.method);
  expect(Array.isArray(f.detection.pattern_ids)).toBe(true);
  expect(f.detection.llm_confidence === null || ["high", "medium", "low"].includes(f.detection.llm_confidence)).toBe(true);
}

function assertValidScore(s: ScoreResult, flags: Flag[]): void {
  for (const v of [s.overall, s.aggregate_component, s.nuclear_floor, s.missing_component]) {
    expect(isInt(v)).toBe(true);
    expect(v).toBeGreaterThanOrEqual(0);
    expect(v).toBeLessThanOrEqual(100);
  }
  expect(Object.keys(s.category_scores)).toEqual([...CATEGORIES]);
  expect(s.flag_counts.tier1 + s.flag_counts.tier2 + s.flag_counts.tier3 + s.flag_counts.tier4).toBe(flags.length);
  expect(s.flag_counts.nuclear).toBe(flags.filter((f) => f.nuclear).length);
  if (s.flag_counts.nuclear > 0) expect(s.overall).toBeGreaterThanOrEqual(76);
}

// ---------------------------------------------------------------------------
// Layer 1: real client code, fake SDK client
// ---------------------------------------------------------------------------

describe("real client code against a fake SDK client (zero network)", () => {
  it("runs the hostile fixture end to end through both passes, model prose on every flag, no fetch", async () => {
    const fake = createFakeAnthropicClient();
    const classifier = createAnthropicClassifier({ client: fake });
    const common = { text: fixture("hostile-lease"), context: DIRECT, document: { master_lease_attached: false } };
    // Pass 1 is what every reader gets; pass 2 is what paying for it buys.
    const free = await analyzeDocument({ ...common, classifier });
    const out = await writeReportProse({ ...common, classifications: free.classifications, classifier });

    // Paying buys words, never a different measurement.
    expect(out.score).toEqual(free.score);
    expect(out.flags.map((f) => f.rule_id)).toEqual(free.flags.map((f) => f.rule_id));
    // ...and before it is paid for, no flag carries a word the model wrote.
    // (The mock derives its headlines from the templates, so the worst-case
    // note is the field that actually distinguishes the two passes here.)
    for (const f of free.flags) expect(f.exposure.worst_case_note).not.toBe("mock worst case");

    expect(fetchCalls).toBe(0);
    expect(fake.requests.length).toBeGreaterThan(0);
    for (const r of fake.requests) {
      expect(r.model).toBe(DEFAULT_MODEL);
      expect(r.temperature).toBe(0);
      expect(r.output_config?.format?.type).toBe("json_schema");
      const content = r.messages[0]!.content;
      expect(typeof content).toBe("string");
      const doc = fixture("hostile-lease").trim();
      expect((content as string).includes(doc)).toBe(false); // never the whole document (§0.3)
      for (const item of JSON.parse(content as string) as { span: string }[]) {
        expect(item.span.length).toBeLessThan(doc.length);
        expect(doc).toContain(item.span);
      }
    }
    expect(out.flags.length).toBeGreaterThan(20);
    for (const f of out.flags) {
      assertValidFlag(f);
      expect(f.detection.method).toBe("pattern_llm");
      expect(f.detection.llm_confidence).toBe("high");
      expect(f.detection.llm_classification).toBe(f.rule_id.toLowerCase());
      expect(f.exposure.worst_case_note).toBe("mock worst case");
    }
    assertValidScore(out.score, out.flags);
    expect(out.score.band).toBe("lawyer");
  });

  it("a refusal stop reason falls back to templates without throwing or fetching", async () => {
    const fake = createFakeAnthropicClient(() => fakeMessage("", { stop_reason: "refusal", content: [] }));
    const classifier = createAnthropicClassifier({ client: fake });
    const out = await analyzeDocument({ text: fixture("one-nuclear"), context: DIRECT, document: { master_lease_attached: false }, classifier });
    expect(fetchCalls).toBe(0);
    expect(fake.requests).toHaveLength(2); // one batch, retried once
    expect(out.flags).toHaveLength(1);
    expect(out.flags[0]!.detection.llm_confidence).toBe("low");
    expect(out.score.overall).toBeGreaterThanOrEqual(76);
  });

  it("a truncated response (max_tokens) is treated as a failure", async () => {
    const fake = createFakeAnthropicClient((batch) => fakeMessage(JSON.stringify(batch.map((r) => mockAnswer(r))), { stop_reason: "max_tokens" }));
    const out = await analyzeDocument({ text: fixture("one-nuclear"), context: DIRECT, document: { master_lease_attached: false }, classifier: createAnthropicClassifier({ client: fake }) });
    expect(out.flags[0]!.detection.llm_confidence).toBe("low");
    expect(fetchCalls).toBe(0);
  });

  it("a leaky model answer through the real client path is caught by the guard", async () => {
    const fake = createFakeAnthropicClient((batch) =>
      JSON.stringify(batch.map((r) => mockAnswer(r, { why_it_matters: "This is unenforceable under § 1950.5." }))),
    );
    const out = await analyzeDocument({ text: fixture("one-nuclear"), context: DIRECT, document: { master_lease_attached: false }, classifier: createAnthropicClassifier({ client: fake }) });
    const f = out.flags[0]!;
    expect(f.detection.llm_confidence).toBe("low");
    expect(LEAK_PATTERN.test(f.why_it_matters)).toBe(false);
    expect(fetchCalls).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Layer 2: offline mock classifier across every fixture
// ---------------------------------------------------------------------------

describe("mock classifier across all fixtures (zero network)", () => {
  for (const name of FIXTURES) {
    it(`${name}: valid flags and score, deterministic across runs`, async () => {
      const run = () => analyzeDocument({ text: fixture(name), context: contextFor(name), document: { master_lease_attached: false }, classifier: createMockClassifier() });
      const a = await run();
      const b = await run();
      expect(fetchCalls).toBe(0);
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
      for (const f of a.flags) assertValidFlag(f);
      assertValidScore(a.score, a.flags);
    });
  }

  it("the mock can reject and extract, driving the same code paths the model would", async () => {
    const classifier = createMockClassifier({
      answer: (r) =>
        r.rule_id === "ENTRY_NO_NOTICE"
          ? { confirmed: false, classification: "not_applicable" }
          : r.rule_id === "TERM_LIQUIDATED_STANDARD"
            ? { extracted_values: { days: null, multiple: 3, amount_cents: null, percent: null } }
            : {},
    });
    const text = fixture("hostile-lease") + "\n\n19. EXIT. An early termination fee of three months' rent applies.";
    const out = await analyzeDocument({ text, context: DIRECT, document: { master_lease_attached: false }, classifier });
    const rules = out.flags.map((f) => f.rule_id);
    expect(rules).not.toContain("ENTRY_NO_NOTICE");
    expect(rules).toContain("TERM_LIQUIDATED_EXCESSIVE");
    expect(classifier.calls.flat().every((r) => r.span.length < text.length)).toBe(true);
    expect(fetchCalls).toBe(0);
  });
});
