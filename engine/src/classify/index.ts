/**
 * classify/index.ts — SCHEMA.md §8 step 4, RULES.md §7.3.
 *
 * Batches of 8 spans, one JSON array in, one JSON array out, positionally
 * aligned. A malformed batch is retried once; on the second failure every
 * candidate in the batch falls back to template prose with
 * `llm_confidence: "low"`. The leak guard runs on every prose field of every
 * item; a hit sends that one candidate to template prose, also "low".
 *
 * Transport failures (network, 4xx/5xx after the SDK's own retries) are
 * treated like a second malformed response: the analysis still completes,
 * on templates. Nothing here throws for a model problem.
 */

import type { Candidate } from "../pattern-pass";
import { RULES, type RuleId } from "../rules";
import { cacheKey, cacheNamespace, type ClassificationCache } from "./cache";
import { findLeak } from "./leak-guard";
import { MalformedResponse, parseDecisionBatch, parseProseBatch } from "./parse";
import { DECISION_SCHEMA, DECISION_SYSTEM_PROMPT, PROSE_SCHEMA, PROSE_SYSTEM_PROMPT, buildUserMessage } from "./prompt";
import type { ClassificationOutcome, ClassificationRequest, Classifier, Decision, Prose, ProseRequest } from "./types";

export * from "./types";
export { cacheKey, cacheNamespace, MemoryClassificationCache, DECISION_FINGERPRINT, PROSE_FINGERPRINT, type ClassificationCache } from "./cache";
export { LEAK_PATTERN, findLeak, isClean } from "./leak-guard";
export { MalformedResponse, parseDecisionBatch, parseProseBatch } from "./parse";
export { DECISION_SYSTEM_PROMPT, PROSE_SYSTEM_PROMPT, DECISION_SCHEMA, PROSE_SCHEMA, CLASSIFICATION_ENUM, buildUserMessage } from "./prompt";
export { EMPTY_USAGE, addUsage, usageSince, inputTokens, formatUsage } from "./usage";

export const BATCH_SIZE = 8;
export const CONTEXT_CHARS = 300;

const NORM_NOTE = new Map<RuleId, string>(RULES.map((r) => [r.rule_id, r.deviation.norm_note]));

/** Key used to join outcomes back to candidates. */
export const candidateKey = (c: Pick<Candidate, "rule_id" | "span">): string => `${c.rule_id}:${c.span.start}`;

/** Build the §7 request for one candidate: the span plus 300 chars either side, from the original text. */
export function toRequest(c: Candidate, text: string, index: number): ClassificationRequest {
  return {
    index,
    rule_id: c.rule_id,
    rule_note: NORM_NOTE.get(c.rule_id) ?? "",
    context_before: text.slice(Math.max(0, c.span.start - CONTEXT_CHARS), c.span.start),
    span: text.slice(c.span.start, c.span.end),
    context_after: text.slice(c.span.end, c.span.end + CONTEXT_CHARS),
  };
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export interface ClassifyOptions {
  /** Called with each attempt's failure; for logging. Never throws. */
  onFailure?: (info: { batch: number; attempt: number; error: string }) => void;
  /** Called when a batch parses successfully; for progress logging. */
  onBatch?: (info: { batch: number; ms: number }) => void;
  /** Batches in flight at once. Default 1 (sequential). Results are identical regardless. */
  concurrency?: number;
  /**
   * Reuse of decisions across runs (§0.2). A cached clause is never sent to
   * the model again, so re-analysing the same lease reproduces the first
   * answer exactly.
   */
  cache?: ClassificationCache;
  /** Namespace for cache keys; defaults to the model name plus a prompt fingerprint. */
  cacheNamespace?: string;
  /** Called once per lease with cache statistics; for logging. */
  onCache?: (info: { hits: number; misses: number }) => void;
}

/** The prose pass takes the same options, over its own cache. */
export interface ProseOptions extends Omit<ClassifyOptions, "cache"> {
  cache?: ClassificationCache<Prose>;
}

type BatchFailure = { reason: "malformed_twice" | "transport_error"; detail: string };
type BatchOutcome<T> = { ok: true; items: (T | null)[] } | ({ ok: false } & BatchFailure);

/**
 * One batch: call, parse, retry once on malformed, give up on the second
 * failure. Shared by both passes; only the prompt, the schema and the parser
 * differ, and each pass supplies all three so neither can borrow the other's.
 */
async function runBatch<Req extends ClassificationRequest, Out>(
  classifier: Classifier,
  batch: readonly Req[],
  batchIndex: number,
  options: Pick<ClassifyOptions, "onFailure" | "onBatch">,
  prompt: string,
  schema: object,
  parse: (text: string, batch: readonly Req[]) => (Out | null)[],
): Promise<BatchOutcome<Out>> {
  const user = buildUserMessage(batch);
  let lastDetail = "";
  let lastReason: BatchFailure["reason"] = "malformed_twice";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const started = Date.now();
    try {
      const text = await classifier.complete(prompt, user, schema);
      const items = parse(text, batch);
      options.onBatch?.({ batch: batchIndex, ms: Date.now() - started });
      return { ok: true, items };
    } catch (e) {
      const err = e as Error;
      lastDetail = err.message;
      lastReason = err instanceof MalformedResponse ? "malformed_twice" : "transport_error";
      options.onFailure?.({ batch: batchIndex, attempt, error: `${err.name}: ${err.message}` });
    }
  }
  return { ok: false, reason: lastReason, detail: lastDetail };
}

/** Run every batch with bounded concurrency, preserving batch order in the results. */
async function runBatches<Req extends { index: number }, Out>(
  batches: readonly (readonly Req[])[],
  concurrency: number,
  run: (batch: readonly Req[], index: number) => Promise<BatchOutcome<Out>>,
): Promise<BatchOutcome<Out>[]> {
  const results: BatchOutcome<Out>[] = new Array(batches.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < batches.length) {
      const b = next++;
      results[b] = await run(batches[b]!, b);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, Math.floor(concurrency)), batches.length) }, worker));
  return results;
}

/**
 * Pass 1 — decide. Returns one outcome per candidate, keyed by
 * `candidateKey`.
 *
 * This is the half that runs for everyone, and everything a reader is shown
 * for free is computed from it: the flag list, the score, the band, the
 * counts. It writes no prose, so it also cannot leak a legal conclusion —
 * there is no free text in its schema for one to live in.
 */
export async function classifyCandidates(
  candidates: readonly Candidate[],
  text: string,
  classifier: Classifier,
  options: ClassifyOptions = {},
): Promise<Map<string, ClassificationOutcome>> {
  const out = new Map<string, ClassificationOutcome>();
  const requests = candidates.map((c, i) => toRequest(c, text, i));

  // A decision already on file is reused verbatim (§0.2).
  const cache = options.cache;
  const namespace = options.cacheNamespace ?? cacheNamespace("default", "decision");
  const keyOf = (i: number): string => cacheKey(namespace, requests[i]!.rule_id, candidates[i]!.excerpt);
  const pending: ClassificationRequest[] = [];
  let hits = 0;
  for (const req of requests) {
    const cached = cache === undefined ? null : await cache.get(keyOf(req.index));
    if (cached === null) {
      pending.push(req);
      continue;
    }
    hits++;
    out.set(candidateKey(candidates[req.index]!), { kind: "classified", classification: cached });
  }
  options.onCache?.({ hits, misses: pending.length });

  const batches = chunk(pending, BATCH_SIZE);
  const results = await runBatches<ClassificationRequest, Decision>(batches, options.concurrency ?? 1, (batch, b) =>
    runBatch(classifier, batch, b, options, DECISION_SYSTEM_PROMPT, DECISION_SCHEMA, parseDecisionBatch),
  );

  for (let b = 0; b < batches.length; b++) {
    const batch = batches[b]!;
    const result = results[b]!;
    for (let i = 0; i < batch.length; i++) {
      const key = candidateKey(candidates[batch[i]!.index]!);
      if (!result.ok) {
        out.set(key, { kind: "fallback", reason: result.reason, detail: result.detail });
        continue;
      }
      const item = result.items[i] ?? null;
      if (item === null) {
        out.set(key, { kind: "fallback", reason: "not_classified", detail: "model omitted this item from the batch" });
        continue;
      }
      if (cache !== undefined) await cache.set(keyOf(batch[i]!.index), item);
      out.set(key, { kind: "classified", classification: item });
    }
  }
  return out;
}

/** Build the prose request for one confirmed candidate, with full context. */
export function toProseRequest(c: Candidate, text: string, index: number, decision: Decision): ProseRequest {
  return { ...toRequest(c, text, index), decided: { one_way: decision.one_way, has_cap: decision.has_cap, extracted_values: decision.extracted_values } };
}

/** One clause to be written about: the request, plus the two keys it is filed under. */
interface ProseTarget {
  request: ProseRequest;
  /** Where the answer lands in the returned map. */
  outKey: string;
  /** Rule and clause text, which is what the prose cache is addressed by. */
  rule_id: string;
  excerpt: string;
}

/**
 * The prose pass itself.
 *
 * Nothing here throws. This runs after payment, and a model failure at that
 * moment must cost the reader wording, never the report: a clause missing
 * from the returned map simply keeps its template prose.
 */
async function runProsePass(targets: readonly ProseTarget[], classifier: Classifier, options: ProseOptions): Promise<Map<string, Prose>> {
  const out = new Map<string, Prose>();
  const cache = options.cache;
  const namespace = options.cacheNamespace ?? cacheNamespace("default", "prose");
  const byIndex = new Map(targets.map((t) => [t.request.index, t]));
  const keyOf = (index: number): string => {
    const t = byIndex.get(index)!;
    return cacheKey(namespace, t.rule_id, t.excerpt);
  };

  const pending: ProseRequest[] = [];
  let hits = 0;
  for (const t of targets) {
    const cached = cache === undefined ? null : await cache.get(keyOf(t.request.index));
    if (cached === null) {
      pending.push(t.request);
      continue;
    }
    hits++;
    // Re-checked on read, so tightening the guard later cannot let an old
    // entry through.
    if (findLeak(cached) === null) out.set(t.outKey, cached);
  }
  options.onCache?.({ hits, misses: pending.length });

  const batches = chunk(pending, BATCH_SIZE);
  const results = await runBatches<ProseRequest, Prose>(batches, options.concurrency ?? 1, (batch, b) =>
    runBatch(classifier, batch, b, options, PROSE_SYSTEM_PROMPT, PROSE_SCHEMA, parseProseBatch),
  );

  for (let b = 0; b < batches.length; b++) {
    const batch = batches[b]!;
    const result = results[b]!;
    if (!result.ok) continue; // templates stand in for the whole batch
    for (let i = 0; i < batch.length; i++) {
      const item = result.items[i];
      if (item === null || item === undefined) continue;
      // Stored even when it leaks: skipping it would re-ask the clause on
      // every unlock, and a stored answer is never served past the guard.
      if (cache !== undefined) await cache.set(keyOf(batch[i]!.index), item);
      if (findLeak(item) !== null) continue;
      out.set(byIndex.get(batch[i]!.index)!.outKey, item);
    }
  }
  return out;
}

/**
 * Pass 2 — write, with the lease text still in hand.
 *
 * Only confirmed candidates are sent: prose for a rejected clause is prose
 * nobody will ever read, and it is three quarters of the output bill.
 */
export async function writeProse(
  candidates: readonly Candidate[],
  text: string,
  decisions: ReadonlyMap<string, ClassificationOutcome>,
  classifier: Classifier,
  options: ProseOptions = {},
): Promise<Map<string, Prose>> {
  const targets: ProseTarget[] = [];
  candidates.forEach((c, i) => {
    const outcome = decisions.get(candidateKey(c));
    if (outcome?.kind !== "classified" || !outcome.classification.confirmed) return;
    targets.push({ request: toProseRequest(c, text, i, outcome.classification), outKey: candidateKey(c), rule_id: c.rule_id, excerpt: c.excerpt });
  });
  return runProsePass(targets, classifier, options);
}

/** The parts of a stored flag the prose pass can still work from. */
export interface StoredFlag {
  rule_id: string;
  excerpt: string;
  span: { start: number };
}

/**
 * Pass 2 — write, at the unlock moment, from a stored report.
 *
 * By then the lease itself is gone: nothing persists the uploaded document,
 * and a test enforces that. What survives is each flag's own excerpt, so the
 * clause is sent alone, with no surrounding context.
 *
 * That costs less than it sounds. Context exists to help the model judge
 * whether a rule really applies — and that judgement was made, and shown to
 * the reader, back when the whole document was in hand. Writing about a
 * clause whose risk is already settled is the part that needs the clause
 * itself, which is exactly what is kept.
 *
 * `decisions` is the decision cache, consulted so each clause can be told
 * what was already concluded about it; a miss just omits that hint.
 */
export async function writeProseForFlags(
  flags: readonly StoredFlag[],
  classifier: Classifier,
  options: ProseOptions & { decisions?: ClassificationCache; decisionNamespace?: string } = {},
): Promise<Map<string, Prose>> {
  const decisionNs = options.decisionNamespace ?? cacheNamespace("default", "decision");
  const targets: ProseTarget[] = [];
  for (const [i, f] of flags.entries()) {
    const decided = options.decisions === undefined ? null : await options.decisions.get(cacheKey(decisionNs, f.rule_id, f.excerpt));
    targets.push({
      request: {
        index: i,
        rule_id: f.rule_id as RuleId,
        rule_note: NORM_NOTE.get(f.rule_id as RuleId) ?? "",
        context_before: "",
        span: f.excerpt,
        context_after: "",
        ...(decided !== null ? { decided: { one_way: decided.one_way, has_cap: decided.has_cap, extracted_values: decided.extracted_values } } : {}),
      },
      outKey: `${f.rule_id}:${f.span.start}`,
      rule_id: f.rule_id,
      excerpt: f.excerpt,
    });
  }
  return runProsePass(targets, classifier, options);
}
