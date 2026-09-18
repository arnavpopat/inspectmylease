import { describe, expect, it } from "vitest";
import {
  BATCH_SIZE,
  CLASSIFICATION_ENUM,
  LEAK_PATTERN,
  MalformedResponse,
  DECISION_SYSTEM_PROMPT,
  candidateKey,
  chunk,
  classifyCandidates,
  findLeak,
  parseDecisionBatch,
  parseProseBatch,
  toRequest,
  type Decision,
  type Prose,
  type ProseRequest,
  type ClassificationRequest,
  type Classifier,
} from "./index";
import { buildRequest, DEFAULT_MODEL, MAX_TOKENS } from "./anthropic";
import { DECISION_SCHEMA, PROSE_SCHEMA, PROSE_SYSTEM_PROMPT } from "./prompt";
import { clampHeadline } from "./parse";
import { PROSE_TEMPLATES } from "../prose/templates";
import { RULES } from "../rules";
import type { Candidate } from "../pattern-pass";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const cand = (rule_id: Candidate["rule_id"], start: number): Candidate => ({
  rule_id,
  span: { start, end: start + 40, page: null },
  excerpt: `clause at ${start}`,
  pattern_ids: [],
});

const DOC = "x".repeat(5000);

/** A well-formed DECISION answer. The decision pass writes no prose, so this
 * carries none: a batch answered with prose fields is malformed, by design. */
const good = (req: ClassificationRequest, over: Partial<Decision> = {}): Decision => ({
  index: req.index,
  confirmed: true,
  classification: req.rule_id.toLowerCase(),
  one_way: true,
  has_cap: false,
  extracted_values: { days: null, multiple: null, amount_cents: null, percent: null },
  confidence: "high",
  ...over,
});

/** A scripted classifier: each call pops the next responder; records every call. */
function mock(responders: ((batch: ClassificationRequest[]) => string | Error)[]): Classifier & { calls: { system: string; batch: ClassificationRequest[] }[] } {
  const calls: { system: string; batch: ClassificationRequest[] }[] = [];
  return {
    calls,
    async complete(system, user) {
      const batch = JSON.parse(user) as ClassificationRequest[];
      calls.push({ system, batch });
      const r = responders.shift();
      if (r === undefined) throw new Error("mock exhausted");
      const out = r(batch);
      if (out instanceof Error) throw out;
      return out;
    },
  };
}

const answerAll = (over: (req: ClassificationRequest) => Partial<Decision> = () => ({})) =>
  (batch: ClassificationRequest[]): string => JSON.stringify(batch.map((r) => good(r, over(r))));

// ---------------------------------------------------------------------------
// Batching and alignment (§7.3)
// ---------------------------------------------------------------------------

describe("classifyCandidates — batching", () => {
  it("sends batches of 8 as one JSON array each, positionally aligned", async () => {
    const cands = Array.from({ length: 20 }, (_, i) => cand("DISP_JURY_WAIVER", i * 100));
    const m = mock([answerAll(), answerAll(), answerAll()]);
    const out = await classifyCandidates(cands, DOC, m);

    expect(BATCH_SIZE).toBe(8);
    expect(m.calls.map((c) => c.batch.length)).toEqual([8, 8, 4]);
    expect(m.calls.every((c) => c.system === DECISION_SYSTEM_PROMPT)).toBe(true);
    expect(out.size).toBe(20);
    for (const c of cands) {
      const o = out.get(candidateKey(c))!;
      expect(o.kind).toBe("classified");
      // The echoed index is the identity check: answer i must land on candidate i.
      if (o.kind === "classified") expect(o.classification.index).toBe(cands.indexOf(c));
    }
  });

  it("with concurrency, every candidate still maps to its own batch's answer", async () => {
    const cands = Array.from({ length: 20 }, (_, i) => cand("DISP_JURY_WAIVER", i * 100));
    // Answers are keyed by the batch content, not call order, so out-of-order completion cannot mislabel.
    const m: Classifier = { async complete(_s, user) { const batch = JSON.parse(user) as ClassificationRequest[]; await new Promise((r) => setTimeout(r, batch.length === 4 ? 1 : 10)); return JSON.stringify(batch.map((r) => good(r))); } };
    const out = await classifyCandidates(cands, DOC, m, { concurrency: 3 });
    for (let i = 0; i < cands.length; i++) {
      const o = out.get(candidateKey(cands[i]!))!;
      expect(o.kind).toBe("classified");
      if (o.kind === "classified") expect(o.classification.index).toBe(i);
    }
  });

  it("sends the span plus 300 chars of context, never the whole document", () => {
    const text = "A".repeat(1000) + "SPAN-TEXT-HERE" + "B".repeat(1000);
    const c: Candidate = { rule_id: "NUC_CONFESSION_JUDGMENT", span: { start: 1000, end: 1014, page: null }, excerpt: "", pattern_ids: [] };
    const req = toRequest(c, text, 3);
    expect(req.index).toBe(3);
    expect(req.span).toBe("SPAN-TEXT-HERE");
    expect(req.context_before).toBe("A".repeat(300));
    expect(req.context_after).toBe("B".repeat(300));
    expect(req.rule_note.length).toBeGreaterThan(0);
  });

  it("chunk splits evenly and keeps order", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 8)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Malformed handling (§7.3: retry once, then templates)
// ---------------------------------------------------------------------------

describe("classifyCandidates — malformed responses", () => {
  it("retries a malformed batch once and uses the good second answer", async () => {
    const cands = [cand("DISP_JURY_WAIVER", 0), cand("DISP_CLASS_WAIVER", 100)];
    const m = mock([() => "not json at all", answerAll()]);
    const out = await classifyCandidates(cands, DOC, m);
    expect(m.calls).toHaveLength(2);
    expect([...out.values()].every((o) => o.kind === "classified")).toBe(true);
  });

  it("an omitted item becomes a single not_classified fallback while its batch-mates are classified", async () => {
    const cands = [cand("DISP_JURY_WAIVER", 0), cand("DISP_CLASS_WAIVER", 100), cand("NUC_CONFESSION_JUDGMENT", 200)];
    const m = mock([(batch) => JSON.stringify([good(batch[0]!), good(batch[2]!)])]);
    const out = await classifyCandidates(cands, DOC, m);
    expect(out.get(candidateKey(cands[0]!))!.kind).toBe("classified");
    expect(out.get(candidateKey(cands[1]!))).toMatchObject({ kind: "fallback", reason: "not_classified" });
    expect(out.get(candidateKey(cands[2]!))!.kind).toBe("classified");
  });

  it("falls back to templates with reason malformed_twice after two bad answers", async () => {
    const cands = [cand("DISP_JURY_WAIVER", 0)];
    const failures: string[] = [];
    const m = mock([() => "not an array at all", () => JSON.stringify([{ nope: true }])]);
    const out = await classifyCandidates(cands, DOC, m, { onFailure: (f) => failures.push(f.error) });
    expect(m.calls).toHaveLength(2);
    const o = out.get(candidateKey(cands[0]!))!;
    expect(o).toMatchObject({ kind: "fallback", reason: "malformed_twice" });
    expect(failures).toHaveLength(2);
    expect(failures[0]).toContain("MalformedResponse");
  });

  it("isolates failure to the failing batch", async () => {
    const cands = Array.from({ length: 10 }, (_, i) => cand("DISP_JURY_WAIVER", i * 100));
    const m = mock([answerAll(), () => "{", () => "{"]);
    const out = await classifyCandidates(cands, DOC, m);
    const kinds = cands.map((c) => out.get(candidateKey(c))!.kind);
    expect(kinds.slice(0, 8).every((k) => k === "classified")).toBe(true);
    expect(kinds.slice(8).every((k) => k === "fallback")).toBe(true);
  });

  it("treats transport errors like malformed: retry once, then fallback with reason transport_error", async () => {
    const cands = [cand("DISP_JURY_WAIVER", 0)];
    const m = mock([() => new Error("ECONNRESET"), () => new Error("529 overloaded")]);
    const out = await classifyCandidates(cands, DOC, m);
    expect(out.get(candidateKey(cands[0]!))).toMatchObject({ kind: "fallback", reason: "transport_error", detail: "529 overloaded" });
  });

  it("never throws for a model problem", async () => {
    const cands = [cand("DISP_JURY_WAIVER", 0)];
    await expect(classifyCandidates(cands, DOC, mock([() => new Error("x"), () => new Error("y")]))).resolves.toBeInstanceOf(Map);
  });
});

// ---------------------------------------------------------------------------
// Leak guard (§9)
// ---------------------------------------------------------------------------

describe("leak guard", () => {
  const clean = { headline: "You pay their legal fees", plain_english: "You pay.", why_it_matters: "It costs you.", worst_case_note: "if sued" };

  it("passes clean prose", () => {
    expect(findLeak(clean)).toBeNull();
  });

  it.each([
    ["illegal", "This clause is illegal."],
    ["unenforceable", "Likely unenforceable in practice."],
    ["void", "This term is void."],
    ["voidable", "The clause may be voidable."],
    ["unlawful", "This is unlawful in practice."],
    ["against the law", "That is against the law."],
    ["violates the code", "It violates the code."],
    ["violate the law", "This may violate the law."],
    ["violation of a statute", "That would be a violation of a statute."],
    ["your right", "This limits your rights."],
    ["statute", "A statute governs this."],
    ["U.S.C.", "See 42 U.S.C. 1983."],
    ["Civ. Code", "Under Civ. Code 1950.5."],
    ["§", "Per § 1950.5."],
    ["case-insensitive", "ILLEGAL under any reading."],
  ])("catches %s", (_label, text) => {
    expect(LEAK_PATTERN.test(text)).toBe(true);
    const leak = findLeak({ ...clean, why_it_matters: text });
    expect(leak?.field).toBe("why_it_matters");
  });

  it("does not fire on ordinary words that merely contain a banned one", () => {
    for (const ok of ["Pay on time to avoid a late fee", "The damage was unavoidable", "Avoiding this fee is simple"]) {
      expect(LEAK_PATTERN.test(ok), ok).toBe(false);
      expect(findLeak({ ...clean, headline: ok })).toBeNull();
    }
  });

  it("lets the model describe breaking the lease's own rules", () => {
    // Every one of these was written by the model on a real lease and wrongly blocked.
    for (const ok of [
      "The landlord can use booking data to find a lease violation",
      "If your lease is ended because you violated the no-smoking rules, you still owe rent",
      "You must report violations before the landlord is required to act",
      "You cannot claim the landlord violated the lease because of it",
      "Having a guest for work purposes can be treated as a violation",
      "Staying past the new move-out date voids the buy-out deal",
      "A violation by one person is treated as a violation by everyone",
    ]) {
      expect(LEAK_PATTERN.test(ok), ok).toBe(false);
    }
  });

  it("still blocks the legal-conclusion sense of the same words", () => {
    for (const bad of [
      "A court may find this violates state law",
      "The clause is void and of no effect",
      "This term is likely unenforceable",
      "Smoking rules that violate the housing code cannot be enforced",
    ]) {
      expect(LEAK_PATTERN.test(bad), bad).toBe(true);
    }
  });

  it("reports the surrounding text so a log says why the guard fired", () => {
    const leak = findLeak({ ...clean, why_it_matters: "A court could hold that this term is void and of no effect." })!;
    expect(leak.match).toBe("void");
    expect(leak.context).toContain("this term is void");
  });

  it("checks every prose field", () => {
    expect(findLeak({ ...clean, headline: "Statute says no" })?.field).toBe("headline");
    expect(findLeak({ ...clean, plain_english: "It is void." })?.field).toBe("plain_english");
    expect(findLeak({ ...clean, worst_case_note: "§ 1" })?.field).toBe("worst_case_note");
  });

  it("the decision pass has no prose to leak, so it cannot trip the guard", async () => {
    // The whole class of leak_guard fallback is gone from the free path:
    // there is no free-text field in the decision schema for one to live in.
    const cands = [cand("IND_DEFEND_UNCAPPED", 0), cand("DISP_JURY_WAIVER", 100)];
    const out = await classifyCandidates(cands, DOC, mock([answerAll()]));
    for (const c of cands) expect(out.get(candidateKey(c))!.kind).toBe("classified");
  });

  it("static copy in the rule table and templates is clean", () => {
    for (const r of RULES) {
      for (const s of [r.deviation.norm_note, r.redline.ask, r.redline.fallback, r.redline.suggested_language, r.redline.post_signing_note]) {
        if (s !== null) expect(LEAK_PATTERN.test(s), `${r.rule_id}: ${s}`).toBe(false);
      }
      const t = PROSE_TEMPLATES[r.rule_id];
      expect(t, `${r.rule_id} has no template`).toBeDefined();
      for (const s of [t.headline, t.plain_english, t.why_it_matters]) expect(LEAK_PATTERN.test(s), `${r.rule_id}: ${s}`).toBe(false);
      expect(t.headline.length, `${r.rule_id} headline too long`).toBeLessThanOrEqual(60);
    }
  });
});

// ---------------------------------------------------------------------------
// Parser (§7.1: only these fields; numbers only in extracted_values)
// ---------------------------------------------------------------------------

describe("parseDecisionBatch", () => {
  const req = (i: number, rule_id: Candidate["rule_id"] = "DISP_JURY_WAIVER"): ClassificationRequest => ({
    index: i, rule_id, rule_note: "", context_before: "", span: "s", context_after: "",
  });
  const batch = [req(0)];
  const one = (over: Record<string, unknown>) => JSON.stringify([{ ...good(batch[0]!), ...over }]);

  const proseReq = (i: number): ProseRequest => ({
    ...req(i),
    decided: { one_way: true, has_cap: false, extracted_values: { days: null, multiple: null, amount_cents: null, percent: null } },
  });
  const proseBatch = [proseReq(0)];
  const goodProse = (r: ProseRequest): Prose => ({
    index: r.index,
    headline: `Item ${r.index}`,
    plain_english: "You pay for this.",
    why_it_matters: "A concrete scenario. It costs you money.",
    worst_case_note: "if it happens",
  });
  const oneProse = (over: Record<string, unknown>) => JSON.stringify([{ ...goodProse(proseBatch[0]!), ...over }]);

  it("the prose parser refuses a decision answer, and the decision parser refuses prose", () => {
    // Neither pass can be served the other's output, whatever a model returns.
    expect(() => parseProseBatch(JSON.stringify([good(batch[0]!)]), proseBatch)).toThrow(MalformedResponse);
    expect(() => parseDecisionBatch(JSON.stringify([goodProse(proseBatch[0]!)]), batch)).toThrow(MalformedResponse);
  });

  it("accepts a well-formed prose answer", () => {
    const items = parseProseBatch(JSON.stringify([goodProse(proseBatch[0]!)]), proseBatch);
    expect(items[0]).toMatchObject({ headline: "Item 0", worst_case_note: "if it happens" });
  });

  it("accepts a well-formed array, with or without code fences", () => {
    expect(parseDecisionBatch(JSON.stringify([good(batch[0]!)]), batch)).toHaveLength(1);
    expect(parseDecisionBatch("```json\n" + JSON.stringify([good(batch[0]!)]) + "\n```", batch)).toHaveLength(1);
  });

  it.each([
    ["not JSON", "hello"],
    ["not an array", JSON.stringify(good(batch[0]!))],
    ["more items than requests", JSON.stringify([good(batch[0]!), good(batch[0]!)])],
    ["same index answered twice", JSON.stringify([good(batch[0]!), { ...good(batch[0]!), index: 0 }])],
    ["index not in the batch", one({ index: 7 })],
    ["extra top-level field", one({ score: 7 })],
    ["missing field", (() => { const g: Record<string, unknown> = { ...good(batch[0]!) }; delete g["confirmed"]; return JSON.stringify([g]); })()],
    // The two passes must not be able to answer each other's questions.
    ["a prose field in a decision answer", one({ headline: "You pay their legal fees" })],
    ["boolean as string", one({ confirmed: "true" })],
    ["bad confidence", one({ confidence: "very high" })],
    ["classification outside enum", one({ classification: "jury_thing" })],
    ["extracted value as string", one({ extracted_values: { days: "30", multiple: null, amount_cents: null, percent: null } })],
    ["extra extracted key", one({ extracted_values: { days: null, multiple: null, amount_cents: null, percent: null, severity: 5 } })],
  ])("rejects %s", (_label, text) => {
    expect(() => parseDecisionBatch(text, batch)).toThrow(MalformedResponse);
  });

  it("aligns by index, so an omitted item is a null slot rather than a batch failure", () => {
    const three = [req(0), req(1), req(2)];
    const text = JSON.stringify([good(three[2]!), good(three[0]!)]); // out of order, item 1 missing
    const items = parseDecisionBatch(text, three);
    expect(items[0]!.index).toBe(0);
    expect(items[1]).toBeNull();
    expect(items[2]!.index).toBe(2);
    // More than half missing is still a malformed batch.
    expect(() => parseDecisionBatch(JSON.stringify([good(three[0]!)]), three)).toThrow(MalformedResponse);
  });

  it("items without an index fall back to positional alignment", () => {
    const two = [req(0), req(1)];
    const strip = (c: Decision) => { const { index: _i, ...rest } = c; return rest; };
    const items = parseDecisionBatch(JSON.stringify([strip(good(two[0]!)), strip(good(two[1]!))]), two);
    expect(items.map((x) => x!.index)).toEqual([0, 1]);
  });

  it("a classification naming a different rule rejects this candidate instead of failing the batch", () => {
    const items = parseDecisionBatch(one({ confirmed: true, classification: "disp_class_waiver" }), batch);
    expect(items[0]!.confirmed).toBe(false);
    expect(items[0]!.classification).toBe("disp_class_waiver");
  });

  it("an over-long headline is clamped at a word boundary instead of failing the batch", () => {
    const long = "You pay the landlord's lawyers even when the landlord caused the problem entirely";
    const items = parseProseBatch(oneProse({ headline: long }), proseBatch);
    expect(items[0]!.headline.length).toBeLessThanOrEqual(60);
    expect(items[0]!.headline.endsWith("…")).toBe(true);
    expect(items[0]!.headline).toBe("You pay the landlord's lawyers even when the landlord…");
    expect(clampHeadline("short")).toBe("short");
  });

  it("accepts not_applicable for a rejected item and numbers in extracted_values", () => {
    const items = parseDecisionBatch(one({ confirmed: false, classification: "not_applicable", extracted_values: { days: 30, multiple: 2, amount_cents: 7500, percent: 5 } }), batch);
    expect(items[0]!.extracted_values).toEqual({ days: 30, multiple: 2, amount_cents: 7500, percent: 5 });
  });

  it("the enum is every rule id lowercased plus not_applicable", () => {
    expect(CLASSIFICATION_ENUM).toHaveLength(RULES.length + 1);
    expect(CLASSIFICATION_ENUM).toContain("ind_defend_uncapped");
    expect(CLASSIFICATION_ENUM).toContain("not_applicable");
  });
});

// ---------------------------------------------------------------------------
// Anthropic request shape (§0.3)
// ---------------------------------------------------------------------------

describe("buildRequest", () => {
  it("uses the default Sonnet model at temperature 0 with the caller's output schema", () => {
    const p = buildRequest("SYS", "USER", DEFAULT_MODEL, DECISION_SCHEMA);
    expect(p.model).toBe("claude-sonnet-4-6");
    expect(p.temperature).toBe(0);
    expect(p.max_tokens).toBe(MAX_TOKENS);
    expect(p.messages).toEqual([{ role: "user", content: "USER" }]);
    expect(p.system).toEqual([{ type: "text", text: "SYS", cache_control: { type: "ephemeral" } }]);
    expect(p.output_config?.format?.type).toBe("json_schema");
    expect(p.output_config?.format?.schema).toBe(DECISION_SCHEMA);
    // Each pass constrains its own response; neither borrows the other's.
    expect(buildRequest("SYS", "USER", DEFAULT_MODEL, PROSE_SCHEMA).output_config?.format?.schema).toBe(PROSE_SCHEMA);
  });

  it("leaves the response unconstrained when no schema is given", () => {
    // What the dev-only gap finder needs; it asks for a shape of its own.
    expect(buildRequest("SYS", "USER", DEFAULT_MODEL).output_config).toBeUndefined();
  });

  it("omits temperature on models that reject sampling parameters", () => {
    expect("temperature" in buildRequest("S", "U", "claude-sonnet-5")).toBe(false);
  });

  it("the prose prompt carries the no-legal-conclusions constraints, which is where prose is written", () => {
    expect(PROSE_SYSTEM_PROMPT).toMatch(/Never state or imply that a clause is illegal, void, unenforceable/);
    expect(PROSE_SYSTEM_PROMPT).toMatch(/Never say a clause is illegal, unlawful, void, or unenforceable/);
    expect(PROSE_SYSTEM_PROMPT).toMatch(/You MAY say that conduct would break or violate the lease's own rules/);
  });

  it("the decision prompt asks for no prose, and forbids inventing numbers", () => {
    expect(DECISION_SYSTEM_PROMPT).toMatch(/Never compute or estimate/);
    expect(DECISION_SYSTEM_PROMPT).toMatch(/Do not write any explanation, description, or summary/);
    for (const field of ["headline", "plain_english", "why_it_matters", "worst_case_note"]) {
      expect(DECISION_SYSTEM_PROMPT, field).not.toContain(field);
    }
  });

  it("the prose prompt tells the model the decision is already settled", () => {
    // Otherwise it hedges in prose about a flag the reader was already shown.
    expect(PROSE_SYSTEM_PROMPT).toMatch(/That judgement is settled/);
    expect(PROSE_SYSTEM_PROMPT).toMatch(/Never hedge about whether it applies/);
  });
});
