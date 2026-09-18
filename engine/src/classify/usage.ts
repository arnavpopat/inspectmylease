/**
 * classify/usage.ts — what a classification cost at the model.
 *
 * The margin on a report is the model bill, and the two halves of that bill
 * are priced differently: output tokens cost several times what input tokens
 * do, and cached input costs a fraction of fresh input. Deciding what to
 * stop generating therefore needs the split, not a total — which is why
 * this is counted at all rather than estimated from a price sheet.
 *
 * Field names match the API's own `usage` block so the numbers here can be
 * read straight against a bill.
 */

import type { TokenUsage } from "./types";

export const EMPTY_USAGE: TokenUsage = Object.freeze({
  input_tokens: 0,
  output_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  calls: 0,
});

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    input_tokens: a.input_tokens + b.input_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
    cache_creation_input_tokens: a.cache_creation_input_tokens + b.cache_creation_input_tokens,
    cache_read_input_tokens: a.cache_read_input_tokens + b.cache_read_input_tokens,
    calls: a.calls + b.calls,
  };
}

/**
 * What was spent between two readings of a running total. A `Classifier`
 * counts from its own construction, so this is how one lease's share is
 * taken out of a corpus run.
 */
export function usageSince(before: TokenUsage, after: TokenUsage): TokenUsage {
  return {
    input_tokens: after.input_tokens - before.input_tokens,
    output_tokens: after.output_tokens - before.output_tokens,
    cache_creation_input_tokens: after.cache_creation_input_tokens - before.cache_creation_input_tokens,
    cache_read_input_tokens: after.cache_read_input_tokens - before.cache_read_input_tokens,
    calls: after.calls - before.calls,
  };
}

/**
 * Every token that entered the model, however it was billed. Fresh, cached
 * and cache-writing input are three prices for one quantity, so they are
 * summed only for the input-vs-output ratio, never for a cost.
 */
export function inputTokens(u: TokenUsage): number {
  return u.input_tokens + u.cache_creation_input_tokens + u.cache_read_input_tokens;
}

/** One line of totals, for a log or a corpus report. */
export function formatUsage(u: TokenUsage): string {
  const io = u.output_tokens === 0 ? "n/a" : `${(inputTokens(u) / u.output_tokens).toFixed(1)}:1`;
  return `in ${inputTokens(u)} (fresh ${u.input_tokens}, cache write ${u.cache_creation_input_tokens}, cache read ${u.cache_read_input_tokens}) | out ${u.output_tokens} | in:out ${io} | ${u.calls} call(s)`;
}
