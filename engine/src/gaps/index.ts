/**
 * gaps/index.ts — DEVELOPMENT ONLY. Never import this from the pipeline,
 * the API, or anything a user can reach. A test enforces that.
 *
 * The scored analysis can only find what a rule exists for, and a rule only
 * fires if its pattern matches. That caps recall at whatever regexes have
 * been written, which is backwards: the model is the better reader. This
 * module closes the loop offline. It shows the model the whole lease, asks
 * what could cost a tenant money or put them at risk, then subtracts
 * everything the rules already caught. What remains is a list of rules
 * worth writing.
 *
 * Nothing here is scored, and nothing here reaches a user. Output is a
 * to-do list for the rule table.
 */

import { clauseWindows } from "../pattern-pass/clauses";
import { normalize, toOriginalSpan, type NormalizedText } from "../pattern-pass/normalize";
import type { Candidate } from "../pattern-pass";
import type { Classifier } from "../classify";
import { stripFences } from "../classify/parse";

/** One thing the model thought a tenant should know about. */
export interface GapFinding {
  /** Verbatim from the lease, used to locate the clause. */
  quote: string;
  /** What it does to the tenant, in the model's words. */
  concern: string;
  /** The model's guess at a rule name, e.g. "USE_GUEST_PRESENCE_REQUIRED". */
  suggested_rule: string;
  /** Offset in the original text, or null when the quote could not be located. */
  offset: number | null;
  /** True when an existing rule already flagged this part of the lease. */
  covered: boolean;
  /** The rule that covers it, when covered. */
  covered_by: string | null;
}

export const GAP_SYSTEM_PROMPT = `You are reading part of a residential lease on behalf of the tenant, before they sign.

List every term in this text that could cost the tenant money, restrict how they live, or expose them to a risk they would not expect. Include ordinary-looking terms if the specifics are unusual: a short guest limit, a large fee, a duty that has no dollar cap, a right the landlord can use at their sole discretion.

Output only a JSON array, no prose and no code fences. Each element:
{"quote": "...", "concern": "...", "suggested_rule": "..."}

- quote: 8 to 25 words copied EXACTLY from the text, enough to locate the clause. Never paraphrase the quote.
- concern: one sentence, second person, saying what it does to the tenant.
- suggested_rule: a short upper-snake-case name for the kind of problem, such as USE_GUEST_LIMIT or FEE_MOVE_OUT_CLEANING.

Ignore boilerplate that carries no consequence for the tenant: definitions, notice addresses, signature blocks, severability, headings. If the text contains nothing of consequence, output [].`;

/** Split the lease into chunks at clause boundaries, so no clause is cut in half. */
export function chunkLease(n: NormalizedText, targetChars = 7000): { text: string; start: number }[] {
  const windows = clauseWindows(n);
  const chunks: { text: string; start: number }[] = [];
  let startIdx: number | null = null;
  let endIdx = 0;
  for (const w of windows) {
    if (startIdx === null) startIdx = w.start;
    endIdx = w.end;
    if (endIdx - startIdx >= targetChars) {
      chunks.push({ text: n.text.slice(startIdx, endIdx), start: startIdx });
      startIdx = null;
    }
  }
  if (startIdx !== null && endIdx > startIdx) chunks.push({ text: n.text.slice(startIdx, endIdx), start: startIdx });
  return chunks;
}

/** Parse one chunk's answer. A malformed answer costs that chunk, not the run. */
export function parseGapResponse(raw: string): { quote: string; concern: string; suggested_rule: string }[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripFences(raw));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: { quote: string; concern: string; suggested_rule: string }[] = [];
  for (const item of parsed) {
    if (typeof item !== "object" || item === null) continue;
    const o = item as Record<string, unknown>;
    if (typeof o["quote"] !== "string" || typeof o["concern"] !== "string") continue;
    const quote = o["quote"].trim();
    if (quote.length < 10) continue;
    out.push({
      quote,
      concern: o["concern"].trim(),
      suggested_rule: typeof o["suggested_rule"] === "string" ? o["suggested_rule"].trim().toUpperCase().replace(/[^A-Z0-9_]+/g, "_") : "UNNAMED",
    });
  }
  return out;
}

/** Collapse whitespace so a quote can be found despite line breaks. */
const flat = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Locate a quote in the normalized text. Falls back to the first eight
 * words, since models routinely trim or extend the tail of a quote.
 */
export function locateQuote(haystackFlat: string, quote: string): number | null {
  const needle = flat(quote);
  let at = haystackFlat.indexOf(needle);
  if (at !== -1) return at;
  const words = needle.split(" ");
  for (const n of [10, 8, 6]) {
    if (words.length < n) continue;
    at = haystackFlat.indexOf(words.slice(0, n).join(" "));
    if (at !== -1) return at;
  }
  return null;
}

export interface FindGapsOptions {
  /** Chunks in flight at once. */
  concurrency?: number;
  onChunk?: (info: { chunk: number; of: number; found: number }) => void;
}

/**
 * Ask the model to read the whole lease, then subtract what the rules
 * already found. Returns every finding, with `covered` marking the ones an
 * existing rule already catches.
 */
export async function findGaps(
  text: string,
  candidates: readonly Candidate[],
  classifier: Classifier,
  options: FindGapsOptions = {},
): Promise<GapFinding[]> {
  const n = normalize(text);
  const chunks = chunkLease(n);
  const haystack = flat(n.text);

  // Where each covered span sits in the flattened text, so a quote can be
  // tested against it by position rather than by string comparison.
  const covered: { from: number; to: number; rule: string }[] = [];
  for (const c of candidates) {
    const body = c.excerpt.replace(/…/g, " ");
    const at = locateQuote(haystack, body);
    if (at !== null) covered.push({ from: at, to: at + flat(body).length, rule: c.rule_id });
  }

  const results: GapFinding[][] = new Array(chunks.length);
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? 3));
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < chunks.length) {
      const i = next++;
      let items: ReturnType<typeof parseGapResponse> = [];
      try {
        items = parseGapResponse(await classifier.complete(GAP_SYSTEM_PROMPT, chunks[i]!.text));
      } catch {
        items = [];
      }
      results[i] = items.map((it) => {
        const at = locateQuote(haystack, it.quote);
        // The quote must START inside a flagged clause. A neighbouring clause
        // that merely follows one is a gap, not a duplicate; the small
        // leading tolerance only absorbs an excerpt trimmed at its head.
        const hit = at === null ? undefined : covered.find((c) => at >= c.from - 20 && at < c.to);
        return {
          quote: it.quote,
          concern: it.concern,
          suggested_rule: it.suggested_rule,
          offset: at === null ? null : toOriginalSpan(n, Math.min(at, n.text.length - 1), Math.min(at + 1, n.text.length)).start,
          covered: hit !== undefined,
          covered_by: hit?.rule ?? null,
        };
      });
      options.onChunk?.({ chunk: i, of: chunks.length, found: results[i]!.length });
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, worker));

  // One entry per distinct quote, in document order.
  const seen = new Set<string>();
  const all: GapFinding[] = [];
  for (const list of results) {
    for (const g of list ?? []) {
      const key = flat(g.quote).slice(0, 60);
      if (seen.has(key)) continue;
      seen.add(key);
      all.push(g);
    }
  }
  all.sort((a, b) => (a.offset ?? Infinity) - (b.offset ?? Infinity));
  return all;
}
