/**
 * classify/leak-guard.ts — SCHEMA.md §9 enforcement on model prose.
 *
 * With no jurisdiction layer, the model is the only place a legal
 * conclusion can leak into the output. Every prose field the model returns
 * is checked here before it is used; a hit sends the whole candidate to
 * template prose with `llm_confidence: "low"`.
 *
 * The pattern targets the legal-conclusion sense of each term, because a
 * lease's own vocabulary overlaps with it (2026-09-16, from live runs):
 *   - `void` is matched as an adjective only (`\bvoid(able)?\b`). It caught
 *     "avoid a late fee" when written bare, and "staying past the date voids
 *     the buy-out deal" when written as `void\w*`; neither is a legal claim.
 *   - `violat*` is matched only with a law-like object. "A violation of the
 *     no-smoking rules" describes the contract; "violates the law" does not.
 *   - `unlawful` and `against the law` were added, since they say the same
 *     thing as `illegal`.
  */

import type { Classification } from "./types";

export const LEAK_PATTERN =
  /illegal|unlawful|unenforceable|against\s+the\s+law|\bvoid(?:able)?\b|violat\w*[^.]{0,25}\b(?:laws?|statutes?|codes?|ordinances?|regulations?)\b|your\s+rights?\b|statute|U\.S\.C\.|Civ\. Code|§/i;

export const PROSE_FIELDS = ["headline", "plain_english", "why_it_matters", "worst_case_note"] as const;
export type ProseField = (typeof PROSE_FIELDS)[number];

export interface Leak {
  field: ProseField;
  match: string;
  /** The words around the match, so a log says why the guard fired. */
  context: string;
}

/** First leaking prose field, or null when all four are clean. */
export function findLeak(prose: Pick<Classification, ProseField>): Leak | null {
  for (const field of PROSE_FIELDS) {
    const text = prose[field];
    const m = LEAK_PATTERN.exec(text);
    if (m !== null) {
      const start = Math.max(0, m.index - 30);
      const end = Math.min(text.length, m.index + m[0].length + 30);
      const context = (start > 0 ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "");
      return { field, match: m[0], context };
    }
  }
  return null;
}

/** True when a single string is free of leak patterns. */
export const isClean = (s: string): boolean => !LEAK_PATTERN.test(s);
