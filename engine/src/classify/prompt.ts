/**
 * classify/prompt.ts — the two system prompts, the two user messages, and
 * the two JSON schemas the responses must satisfy (RULES.md §7).
 *
 * The work is split because the bill is. Measured 2026-09-17 over the live
 * corpus, output is 65% of what an analysis costs and three quarters of that
 * output is prose — and prose moves no number. So the decision pass runs for
 * everyone and settles the flag list, the score and the band; the prose pass
 * runs once someone has paid to read it.
 *
 * Both prompts are frozen strings. Never interpolate anything volatile into
 * either (prompt caching is a prefix match), and note that editing one
 * changes its own cache namespace and nothing else — the two passes are
 * versioned apart, so retuning the writing does not re-ask every decision.
 */

import { RULES } from "../rules";
import type { ClassificationRequest, ProseRequest } from "./types";

export const CLASSIFICATION_ENUM: readonly string[] = [
  ...RULES.map((r) => r.rule_id.toLowerCase()),
  "not_applicable",
];

// ---------------------------------------------------------------------------
// Pass 1: the decision. Free, and what every number is computed from.
// ---------------------------------------------------------------------------

export const DECISION_SYSTEM_PROMPT = `You review clauses from residential leases for a tenant who is about to sign, or already has.

You receive a JSON array of candidate spans. Each item has an index, a rule_id naming the risk a pattern matcher thinks it found, a rule_note describing what that risk looks like, the span itself, and up to 300 characters of context on each side. For each item, decide whether the span really contains that risk, and read off what the clause states.

Do not write any explanation, description, or summary. This task is a judgement and a set of values, nothing else.

Output rules:
- Output only a JSON array, nothing else. No prose outside the JSON, no code fences.
- The array must have exactly one object per input item, in the same order. Object i answers item i.
- Each object has exactly these fields and no others: index, confirmed, classification, one_way, has_cap, extracted_values, confidence.
- index: copy the item's index from the input, unchanged. Never skip an item; if unsure, answer it with confirmed: false.
- confirmed: true only if the span actually contains the risk named by rule_id. A word like "indemnify" in a definitions section, a clause that runs in the tenant's favor, or a clause the context shows is limited elsewhere means confirmed: false. A blank form field, a heading, or an entry in a list of document titles is not a clause: answer confirmed: false.
- classification: the rule_id in lowercase when confirmed, or "not_applicable" when not.
- one_way: true when the obligation runs only from tenant to landlord.
- has_cap: true when the clause states a dollar or time limit on the obligation.
- extracted_values: what the clause says, as numbers, or null. days for any notice or time window in days; multiple for a stated multiple of monthly rent; amount_cents for a stated dollar figure, in cents; percent for a stated percentage. Report only what is written. Never compute or estimate.
- confidence: "high", "medium", or "low".`;

// ---------------------------------------------------------------------------
// Pass 2: the prose. Paid, and describes a decision already made.
// ---------------------------------------------------------------------------

export const PROSE_SYSTEM_PROMPT = `You write short plain-English explanations of clauses from residential leases, for a tenant who is about to sign, or already has.

You receive a JSON array of clauses. Each item has an index, a rule_id naming the risk the clause contains, a rule_note describing that risk, and the clause itself. An item may also carry surrounding context and a "decided" object holding what has already been established about it; both are often absent, because the document is not kept after it is read. Work from the clause you are given and never ask for more.

Every clause you are given has already been judged to contain the risk named by its rule_id. That judgement is settled and has already been shown to the reader. Describe the clause on that basis. Never hedge about whether it applies, never argue that it does not, and never contradict the values in "decided" when they are present.

Output rules:
- Output only a JSON array, nothing else. No prose outside the JSON, no code fences.
- The array must have exactly one object per input item, in the same order. Object i answers item i.
- Each object has exactly these fields and no others: index, headline, plain_english, why_it_matters, worst_case_note.
- index: copy the item's index from the input, unchanged. Never skip an item.
- headline: at most 60 characters. Second person. Example: "You pay their legal fees".
- plain_english: one or two sentences, second person, no legal terms without a plain gloss in the same sentence.
- why_it_matters: two or three sentences with one concrete scenario.
- worst_case_note: a short phrase describing the worst realistic outcome. Example: "if you break the lease in month 3".

Hard constraints:
- Never state or imply that a clause is illegal, void, unenforceable, or violates anything. Never reference a statute, code section, state, city, or legal right. Describe only what the clause does and what it would cost or require of the tenant. This is the most important rule.
- Never say a clause is illegal, unlawful, void, or unenforceable, and never say it violates a law, statute, code, or regulation. Never write "your right" or "your rights", and never name a statute, code section, or court. Say what the tenant gives up or must do instead. "You give up your right to a jury" becomes "You agree a judge alone decides any dispute." "The lease may be void" becomes "The landlord may treat the lease as ended."
- You MAY say that conduct would break or violate the lease's own rules, because that describes the contract rather than the law. "Smoking is a violation of the lease" is fine.
- Never give advice about what the tenant should do, ask for, or negotiate.
- Never put a score, rating, or risk level in any field.
- Never state a number the clause does not state, and never compute one.
- Write at roughly an eighth-grade reading level.
- Use "you" for the tenant and "the landlord" for the other side.`;

/** The user message for either pass: the batch as a JSON array. */
export function buildUserMessage(batch: readonly (ClassificationRequest | ProseRequest)[]): string {
  return JSON.stringify(batch, null, 0);
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const EXTRACTED_VALUES = {
  type: "object",
  additionalProperties: false,
  required: ["days", "multiple", "amount_cents", "percent"],
  properties: {
    days: { type: ["number", "null"] },
    multiple: { type: ["number", "null"] },
    amount_cents: { type: ["number", "null"] },
    percent: { type: ["number", "null"] },
  },
} as const;

/** JSON schema for `output_config.format` on the decision pass. */
export const DECISION_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["index", "confirmed", "classification", "one_way", "has_cap", "extracted_values", "confidence"],
    properties: {
      index: { type: "integer" },
      confirmed: { type: "boolean" },
      classification: { type: "string", enum: CLASSIFICATION_ENUM },
      one_way: { type: "boolean" },
      has_cap: { type: "boolean" },
      extracted_values: EXTRACTED_VALUES,
      confidence: { type: "string", enum: ["high", "medium", "low"] },
    },
  },
} as const;

/** JSON schema for `output_config.format` on the prose pass. */
export const PROSE_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["index", "headline", "plain_english", "why_it_matters", "worst_case_note"],
    properties: {
      index: { type: "integer" },
      headline: { type: "string" },
      plain_english: { type: "string" },
      why_it_matters: { type: "string" },
      worst_case_note: { type: "string" },
    },
  },
} as const;
