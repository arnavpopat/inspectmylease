/**
 * run-corpus.ts — run the full pipeline over a set of lease files and report.
 *
 *   npx tsx scripts/run-corpus.ts [--llm=off|mock|anthropic] [--model=ID] [--out=PATH] <file>...
 *
 * Files may be .txt, .pdf, or .docx. Default --llm=off (pattern-only).
 * --llm=anthropic requires ANTHROPIC_API_KEY and makes real API calls.
 * --model overrides ANTHROPIC_MODEL, for comparing one model against another;
 * the dump it writes is what scripts/compare-decisions.ts reads.
 *
 * Prints, per lease: overall, band, flag count, and every flag whose
 * llm_confidence is "low" or that fell back because of the leak guard.
 * Then: rules that fired on every lease, and active rules that fired on none.
 *
 * With --llm=anthropic it also prints the token bill, split input vs output,
 * which is the measurement the classification split is decided on: splitting
 * the pass saves output tokens only, so it is worth doing in proportion to
 * how much of the bill output actually is. Cache hits cost nothing new, so
 * measure on a cold cache (--no-cache) or the answer is a flattering zero.
 */
import { basename, extname } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createAnthropicClassifier, DEFAULT_MODEL } from "../src/classify/anthropic";
import { cacheNamespace, formatUsage, inputTokens, usageSince, EMPTY_USAGE, type Classification, type ClassificationCache, type TokenUsage } from "../src/classify";
import { createMockClassifier } from "../src/classify/mock";
import { classifyCandidates, type ClassificationOutcome, type Classifier } from "../src/classify";
import { extract } from "../src/extract";
import { applyContextGates, assemble } from "../src/analyze";
import { runPatternPass } from "../src/pattern-pass";
import { RULES } from "../src/rules";
import type { LeaseContext } from "../src/types";

const args = process.argv.slice(2);
const llmArg = (args.find((a) => a.startsWith("--llm="))?.split("=")[1] ?? "off") as "off" | "mock" | "anthropic";
const noCache = args.includes("--no-cache");
const cachePath = args.find((a) => a.startsWith("--cache="))?.split("=")[1] ?? "test/corpus/classification-cache.json";
const files = args.filter((a) => !a.startsWith("--"));
if (files.length === 0) {
  console.error("usage: npx tsx scripts/run-corpus.ts [--llm=off|mock|anthropic] [--model=ID] [--out=PATH] <file>...");
  process.exit(2);
}

// One value, used for both the client and the cache namespace. Deciding them
// separately once meant ANTHROPIC_MODEL renamed the namespace while the
// default model kept answering, filing one model's decisions under another's
// name — the same cross-contamination the mock namespace exists to prevent.
const model = args.find((a) => a.startsWith("--model="))?.split("=")[1] ?? process.env["ANTHROPIC_MODEL"] ?? DEFAULT_MODEL;

let classifier: Classifier | null = null;
if (llmArg === "mock") classifier = createMockClassifier();
if (llmArg === "anthropic") {
  if (!process.env["ANTHROPIC_API_KEY"]) { console.error("ANTHROPIC_API_KEY is not set"); process.exit(2); }
  classifier = createAnthropicClassifier({ model });
}

/**
 * A JSON file of classification decisions, so re-running the corpus costs
 * nothing and cannot drift. Delete the file (or pass --no-cache) to force
 * fresh model calls.
 */
function fileCache(path: string): ClassificationCache & { save(): void; size(): number } {
  const entries: Record<string, Classification> = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, Classification>) : {};
  let dirty = false;
  return {
    async get(key) { return entries[key] ?? null; },
    async set(key, value) { entries[key] = value; dirty = true; },
    save() {
      if (!dirty) return;
      try {
        writeFileSync(path, JSON.stringify(entries, null, 2));
        dirty = false;
      } catch (e) {
        process.stderr.write(`[cache] could not write ${path}: ${(e as Error).message}\n`);
      }
    },
    size() { return Object.keys(entries).length; },
  };
}
const cache = llmArg !== "off" && !noCache ? fileCache(cachePath) : null;
// The mock gets its own namespace, so its answers can never be reused as if
// a real model had produced them.
const namespace = cacheNamespace(llmArg === "mock" ? "mock" : model);

const CONTEXT: LeaseContext = {
  state: null, city: null, lease_type: "direct", monthly_rent_cents: 240_000, deposit_cents: 480_000,
  term_months: 12, tenant_count: 2, already_signed: false, move_in_date: null,
};

interface Row { name: string; overall: number; band: string; flags: number; nuclear: number; rules: Set<string>; lowOrLeak: string[]; failures: string[]; candidateRules: Set<string>; usage: TokenUsage | null }
const dump: Record<string, unknown> = {};

const rows: Row[] = [];
for (const file of files) {
  const name = basename(file);
  const ext = extname(file).toLowerCase();
  const context: LeaseContext = name.startsWith("sublease") ? { ...CONTEXT, lease_type: "sublease", tenant_count: 1 } : CONTEXT;
  const source = ext === ".txt" ? { kind: "text" as const, text: readFileSync(file, "utf8") } : { kind: "auto" as const, bytes: new Uint8Array(readFileSync(file)), filename: name };
  // Usage runs from the classifier's construction, so each lease's share is
  // the difference across it.
  const usageBefore = classifier?.usage?.() ?? null;
  try {
    const extracted = await extract(source);
    const document = { ...extracted.document, master_lease_attached: false };
    const candidates = runPatternPass(extracted.text);
    const gated = applyContextGates(candidates, context, document);
    const failures: string[] = [];
    let classifications: ReadonlyMap<string, ClassificationOutcome> | undefined;
    process.stderr.write(`[${new Date().toISOString()}] ${name}: ${gated.length} candidates, ${Math.ceil(gated.length / 8)} batch(es)\n`);
    if (classifier !== null) {
      classifications = await classifyCandidates(gated, extracted.text, classifier, {
        ...(cache !== null ? { cache, cacheNamespace: namespace } : {}),
        onCache: (i) => process.stderr.write(`[${new Date().toISOString()}]   cache: ${i.hits} reused, ${i.misses} to classify\n`),
        onFailure: (f) => { failures.push(`batch ${f.batch} attempt ${f.attempt}: ${f.error}`); process.stderr.write(`[${new Date().toISOString()}]   batch ${f.batch} attempt ${f.attempt} failed: ${f.error.slice(0, 160)}\n`); },
        onBatch: (b) => process.stderr.write(`[${new Date().toISOString()}]   batch ${b.batch} ok in ${b.ms}ms\n`),
        concurrency: 4,
      });
    }
    const out = assemble(candidates, { text: extracted.text, context, document, ...(classifications ? { classifications } : {}) });
    const lowOrLeak: string[] = [];
    for (const f of out.flags) {
      const o = classifications?.get(`${f.rule_id}:${f.span.start}`);
      const leak = o?.kind === "fallback" && o.reason === "leak_guard" ? ` LEAK(${o.detail})` : "";
      const fb = o?.kind === "fallback" && o.reason !== "leak_guard" ? ` FALLBACK(${o.reason})` : "";
      if (f.detection.llm_confidence === "low" || leak) lowOrLeak.push(`${f.rule_id}${leak}${fb}${f.detection.llm_confidence === "low" && !leak && !fb ? " (model said low)" : ""}`);
    }
    cache?.save();
    const usageAfter = classifier?.usage?.() ?? null;
    const usage = usageBefore !== null && usageAfter !== null ? usageSince(usageBefore, usageAfter) : null;
    if (usage !== null) process.stderr.write(`[${new Date().toISOString()}]   tokens: ${formatUsage(usage)}\n`);
    rows.push({ name, overall: out.score.overall, band: out.score.band, flags: out.flags.length, nuclear: out.score.flag_counts.nuclear, rules: new Set(out.flags.map((f) => f.rule_id)), lowOrLeak, failures, candidateRules: new Set(gated.map((c) => c.rule_id)), usage });
    dump[name] = {
      score: out.score,
      candidates: gated.map((c) => ({ rule_id: c.rule_id, start: c.span.start, excerpt: c.excerpt, outcome: classifications?.get(`${c.rule_id}:${c.span.start}`) ?? null })),
      flags: out.flags.map((f) => ({ rule_id: f.rule_id, normalized: f.scoring.normalized, band: f.scoring.band, nuclear: f.nuclear, confidence: f.detection.llm_confidence, headline: f.headline, excerpt: f.excerpt })),
    };
  } catch (e) {
    rows.push({ name, overall: -1, band: `ERROR ${(e as Error).name}: ${(e as Error).message}`, flags: 0, nuclear: 0, rules: new Set(), lowOrLeak: [], failures: [], candidateRules: new Set(), usage: null });
  }
}

console.log(`mode: llm=${llmArg}${llmArg === "anthropic" ? `, model=${model}` : ""}${cache !== null ? `, cache=${cachePath} (${cache.size()} entries)` : ", cache off"}\n`);
console.log("lease | overall | band | flags | nuclear");
for (const r of rows) console.log(`${r.name} | ${r.overall} | ${r.band} | ${r.flags} | ${r.nuclear}`);
console.log("\nlow confidence / leak guard / fallbacks:");
let any = false;
for (const r of rows) {
  for (const x of r.lowOrLeak) { console.log(`  ${r.name}: ${x}`); any = true; }
  for (const x of r.failures) { console.log(`  ${r.name}: ${x}`); any = true; }
}
if (!any) console.log(classifier === null ? "  (none possible: pattern-only mode, no model ran)" : "  (none)");

const ok = rows.filter((r) => r.overall >= 0);
const active = RULES.filter((r) => r.active).map((r) => r.rule_id);
const everywhere = active.filter((id) => ok.length > 0 && ok.every((r) => r.rules.has(id)));
const nowhere = active.filter((id) => ok.every((r) => !r.rules.has(id)));
const candidateNowhere = active.filter((id) => ok.every((r) => !r.candidateRules.has(id)));
const rejectedEverywhere = nowhere.filter((id) => !candidateNowhere.includes(id));
console.log(`\nfired on every lease (${everywhere.length}): ${everywhere.join(", ") || "(none)"}`);
console.log(`fired on no lease (${nowhere.length} of ${active.length}): ${nowhere.join(", ")}`);
console.log(`  of which the pattern pass never even proposed (${candidateNowhere.length}): ${candidateNowhere.join(", ")}`);
console.log(`  of which were proposed but the model rejected every time (${rejectedEverywhere.length}): ${rejectedEverywhere.join(", ") || "(none)"}`);
// ---------------------------------------------------------------------------
// The bill
// ---------------------------------------------------------------------------

const measured = rows.filter((r) => r.usage !== null && r.usage.calls > 0);
if (measured.length > 0) {
  const total = measured.reduce<TokenUsage>((acc, r) => ({
    input_tokens: acc.input_tokens + r.usage!.input_tokens,
    output_tokens: acc.output_tokens + r.usage!.output_tokens,
    cache_creation_input_tokens: acc.cache_creation_input_tokens + r.usage!.cache_creation_input_tokens,
    cache_read_input_tokens: acc.cache_read_input_tokens + r.usage!.cache_read_input_tokens,
    calls: acc.calls + r.usage!.calls,
  }), { ...EMPTY_USAGE });
  console.log("\ntokens per lease:");
  console.log("lease | in | out | in:out | calls");
  for (const r of measured) {
    const u = r.usage!;
    console.log(`${r.name} | ${inputTokens(u)} | ${u.output_tokens} | ${u.output_tokens === 0 ? "n/a" : `${(inputTokens(u) / u.output_tokens).toFixed(1)}:1`} | ${u.calls}`);
  }
  console.log(`\ntotal: ${formatUsage(total)}`);
  console.log(`mean per lease: in ${Math.round(inputTokens(total) / measured.length)}, out ${Math.round(total.output_tokens / measured.length)}, ${(total.calls / measured.length).toFixed(1)} calls`);
  if (total.cache_read_input_tokens > 0) {
    console.log("note: some input was served from the prompt cache and cost a fraction of fresh input. Re-run with --no-cache for the cold number.");
  }
} else if (classifier !== null) {
  console.log("\ntokens: not reported by this classifier (the offline mock does not talk to an API, so there is nothing to count)");
}

const outFile = args.find((a) => a.startsWith("--out="))?.split("=")[1] ?? `test/corpus/results-${llmArg}.json`;
writeFileSync(outFile, JSON.stringify(dump, null, 2));
console.log(`\nper-lease detail written to ${outFile}`);
cache?.save();
