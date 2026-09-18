/**
 * classify/types.ts — RULES.md §7 LLM classification contract.
 */

import type { RuleId } from "../rules";
import type { LlmConfidence } from "../types";

/**
 * What the model DECIDES about a span. Every field here moves a number:
 * the flag list, the score, the band, the counts, the exposure. This is the
 * half that has to run before anyone has paid, because it is what the free
 * count is counted from.
 */
export interface Decision {
  /** Echo of the request index; used to align the response to the batch. */
  index: number;
  confirmed: boolean;
  /** Lowercased rule_id of the candidate, or "not_applicable" when rejected. */
  classification: string;
  one_way: boolean;
  has_cap: boolean;
  /** What the clause SAYS. Code decides what it means. */
  extracted_values: {
    days: number | null;
    multiple: number | null;
    amount_cents: number | null;
    percent: number | null;
  };
  confidence: LlmConfidence;
}

/**
 * What the model WRITES about a span. Three quarters of the output bill and
 * not one number: nothing here is read by scoring, so it can wait until
 * someone has paid to read it.
 *
 * `worst_case_note` sits on this side despite feeding `exposure`, because
 * what it sets there is a sentence rather than a figure, and because the
 * anonymous view ships no flag at all — a free reader never sees it. The
 * leak guard's `PROSE_FIELDS` draws the same four-field line independently.
 */
export interface Prose {
  index: number;
  headline: string;
  plain_english: string;
  why_it_matters: string;
  worst_case_note: string;
}

/**
 * Both halves of one answer: the §7.1 shape as it was before the split, and
 * still what a fully classified candidate amounts to.
 */
export type Classification = Decision & Omit<Prose, "index">;

/** Which half of the work a call is doing. Picks the prompt, schema and cache namespace. */
export type Pass = "decision" | "prose";

/** One span as sent to the model: the span plus 300 chars of surrounding context and the rule that fired. */
export interface ClassificationRequest {
  /** Position within the batch; the response is aligned by this. */
  index: number;
  rule_id: RuleId;
  /** What the rule looks for, in plain words (the rule's norm_note). */
  rule_note: string;
  /** Text before the span, up to 300 chars. */
  context_before: string;
  /** The candidate span itself. */
  span: string;
  /** Text after the span, up to 300 chars. */
  context_after: string;
}

/**
 * One span as sent to the prose pass: everything the decision pass saw,
 * plus what it concluded. Prose describes a decision that has already been
 * made — it never revisits it, because the free count was published from it
 * and the paid report has to agree with what the reader was already shown.
 */
export interface ProseRequest extends ClassificationRequest {
  /**
   * What the decision pass concluded, when it can still be found. Optional
   * because at the unlock moment it is looked up from the decision cache,
   * and a miss must cost wording rather than the report.
   */
  decided?: Pick<Decision, "one_way" | "has_cap" | "extracted_values">;
}

/** Why a candidate ended up on template prose instead of model prose. */
export type FallbackReason = "malformed_twice" | "transport_error" | "leak_guard" | "not_classified";

/**
 * Outcome per candidate after batching, parsing and retry.
 *
 * Carries a `Decision`, not a `Classification`: prose is fetched separately
 * and merged in by the caller, so nothing downstream can quietly read a
 * headline off a result that has not paid for one. A full `Classification`
 * still satisfies this, which is what lets the pattern-only and test paths
 * pass one straight through.
 */
export type ClassificationOutcome =
  | { kind: "classified"; classification: Decision }
  | { kind: "fallback"; reason: FallbackReason; detail: string | null };

/**
 * Tokens spent, split the way the bill splits them. See ./usage.ts.
 */
export interface TokenUsage {
  /** Fresh input: everything not served from or written to the prompt cache. */
  input_tokens: number;
  output_tokens: number;
  /** Prompt-cache writes — the system prompt on the first call of a window. */
  cache_creation_input_tokens: number;
  /** Prompt-cache hits — the system prompt on every call after that. */
  cache_read_input_tokens: number;
  /** How many model calls these totals cover. */
  calls: number;
}

/**
 * The only thing the orchestrator needs from a model: given the system
 * prompt and the user message (a JSON array), return the raw response text.
 * The Anthropic implementation is in ./anthropic.ts; tests use mocks.
 */
export interface Classifier {
  /**
   * `schema` constrains the response via `output_config.format`. Each pass
   * supplies its own, so a decision answer can never come back in prose
   * shape. Omitting it leaves the response unconstrained, which is what the
   * dev-only gap finder needs.
   */
  complete(system: string, user: string, schema?: object): Promise<string>;
  /**
   * Tokens spent since this classifier was built, for a classifier that
   * talks to a real API and can therefore say. Left off deliberately by the
   * offline mocks: zeros would read as "this cost nothing" where the truth
   * is "nobody measured".
   */
  usage?(): TokenUsage;
}
