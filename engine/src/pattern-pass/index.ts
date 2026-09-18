/**
 * pattern-pass/index.ts — RULES.md §1, end to end.
 *
 *   text ─▶ normalize (§1.1) ─▶ clause windows (§1.2) ─▶ evaluate matchers
 *        ─▶ span expansion + excerpt (§1.3) ─▶ dedup (§1.4)
 *        ─▶ precedence (§1.5) ─▶ Candidate[]
 *
 * Pure: no I/O, no randomness, no dependence on context beyond the text.
 * Same input always yields the same output in the same order.
 */

import { PATTERNS, type PatternId } from "../patterns";
import { PRECEDENCE, type RuleId } from "../rules";
import { clauseWindows, type ClauseWindow } from "./clauses";
import { MATCHERS, globalPattern, type RuleMatcher, type WindowCtx } from "./matchers";
import { normalize, pageOf, toOriginalSpan, type NormalizedText } from "./normalize";

export { normalize, toOriginalSpan, pageOf, type NormalizedText } from "./normalize";
export { clauseWindows, MAX_WINDOW_CHARS, type ClauseWindow } from "./clauses";
export { MATCHERS, UNMATCHABLE_RULES, type RuleMatcher, type WindowCtx } from "./matchers";

export interface Candidate {
  rule_id: RuleId;
  /** Offsets into the ORIGINAL text; `page` is 1-based, null when the text has no page breaks. */
  span: { start: number; end: number; page: number | null };
  /** Clause text, max 400 chars, ellipsized at sentence boundaries (§1.3). */
  excerpt: string;
  /** §2 primitives that matched inside the window, in §2 order. */
  pattern_ids: PatternId[];
}

export const MAX_EXCERPT_CHARS = 400;
const ELLIPSIS = "…";

// ---------------------------------------------------------------------------
// Window context with memoized primitive tests
// ---------------------------------------------------------------------------

function makeCtx(text: string, doc: string, docCache: Map<string, boolean>): WindowCtx {
  const firstIdx = new Map<PatternId, number>();
  const first = (p: PatternId): number => {
    let v = firstIdx.get(p);
    if (v === undefined) {
      v = text.search(PATTERNS[p]);
      firstIdx.set(p, v);
    }
    return v;
  };
  return {
    text,
    doc,
    first,
    has: (p) => first(p) !== -1,
    count: (p) => {
      if (first(p) === -1) return 0;
      const re = globalPattern(p);
      let c = 0;
      while (re.exec(text) !== null) {
        c++;
        if (re.lastIndex === 0) break;
      }
      return c;
    },
    test: (re) => re.test(text),
    docTest: (re) => {
      const key = re.source + "/" + re.flags;
      let v = docCache.get(key);
      if (v === undefined) {
        v = re.test(doc);
        docCache.set(key, v);
      }
      return v;
    },
  };
}

// ---------------------------------------------------------------------------
// §1.3 excerpt
// ---------------------------------------------------------------------------

const SENTENCE_SPLIT = /[.!?;:](?=\s)/g;

/** Sentence [start, end) ranges within `text`, covering it completely. */
function sentenceRanges(text: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let s = 0;
  SENTENCE_SPLIT.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SENTENCE_SPLIT.exec(text)) !== null) {
    const e = m.index + 1;
    out.push({ start: s, end: e });
    s = e;
  }
  if (s < text.length) out.push({ start: s, end: text.length });
  if (out.length === 0) return [{ start: 0, end: text.length }];
  // A heading like "4. SECURITY DEPOSIT." splits as its own sentence; fold it
  // into the sentence that follows so an excerpt never consists of a heading alone.
  const merged: { start: number; end: number }[] = [];
  for (const r of out) {
    const prev = merged[merged.length - 1];
    if (prev !== undefined && isHeadingSentence(text.slice(prev.start, prev.end))) prev.end = r.end;
    else merged.push({ ...r });
  }
  return merged;
}

const isHeadingSentence = (s: string): boolean => {
  const t = s.trim();
  return t.length <= 48 && !/\p{Ll}/u.test(t);
};

/** Cut `s` to at most `max` chars at a word boundary, never mid-word. */
function cutAtWord(s: string, max: number): string {
  if (s.length <= max) return s;
  const sp = s.lastIndexOf(" ", max);
  return (sp > 0 ? s.slice(0, sp) : s.slice(0, max)).trimEnd();
}

/**
 * Trim a clause window to `MAX_EXCERPT_CHARS`: keep the sentence containing
 * `anchor` plus as much leading context as fits; ellipsize with `…` at
 * sentence boundaries only. A single sentence longer than the cap is the one
 * case where the cut lands at a word boundary instead.
 */
export function buildExcerpt(windowText: string, anchor: number): string {
  const whole = windowText.trim();
  if (whole.length <= MAX_EXCERPT_CHARS) return whole;
  const sentences = sentenceRanges(windowText);
  let k = sentences.findIndex((r) => anchor >= r.start && anchor < r.end);
  if (k === -1) k = 0;

  const matched = windowText.slice(sentences[k]!.start, sentences[k]!.end).trim();
  const trailing = k < sentences.length - 1 ? ELLIPSIS : "";
  if (matched.length + trailing.length > MAX_EXCERPT_CHARS) {
    return cutAtWord(matched, MAX_EXCERPT_CHARS - 1) + ELLIPSIS;
  }

  let j = k;
  while (j > 0) {
    const candidateStart = sentences[j - 1]!.start;
    const body = windowText.slice(candidateStart, sentences[k]!.end).trim();
    const leading = j - 1 > 0 ? ELLIPSIS : "";
    if (leading.length + body.length + trailing.length > MAX_EXCERPT_CHARS) break;
    j--;
  }
  const leading = j > 0 ? ELLIPSIS : "";
  const body = windowText.slice(sentences[j]!.start, sentences[k]!.end).trim();
  return leading + body + trailing;
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

interface Hit {
  matcher: RuleMatcher;
  window: ClauseWindow;
  /** Offset within the window of the earliest primitive match (0 if none). */
  anchor: number;
  pattern_ids: PatternId[];
  /** Matches of `matcher.patterns[0]` in the window, for `anchorOnce` selection. */
  anchorCount: number;
}

const PATTERN_ORDER = new Map<PatternId, number>(
  (Object.keys(PATTERNS) as PatternId[]).map((id, i) => [id, i]),
);

function evaluate(n: NormalizedText, windows: readonly ClauseWindow[]): Hit[] {
  const doc = n.text;
  const docCache = new Map<string, boolean>();
  const hits: Hit[] = [];
  const onceBest = new Map<RuleId, Hit>();

  for (const window of windows) {
    const text = doc.slice(window.start, window.end);
    const ctx = makeCtx(text, doc, docCache);
    for (const matcher of MATCHERS) {
      if (!matcher.fires(ctx)) continue;
      const matched = matcher.patterns.filter((p) => ctx.has(p));
      matched.sort((a, b) => PATTERN_ORDER.get(a)! - PATTERN_ORDER.get(b)!);
      const firsts = matched.map((p) => ctx.first(p));
      const anchor = firsts.length > 0 ? Math.min(...firsts) : 0;
      const anchorPattern = matcher.patterns[0];
      const hit: Hit = {
        matcher,
        window,
        anchor,
        pattern_ids: matched,
        anchorCount: anchorPattern === undefined ? 0 : ctx.count(anchorPattern),
      };
      if (matcher.anchorOnce === true) {
        const best = onceBest.get(matcher.rule_id);
        if (best === undefined || hit.anchorCount > best.anchorCount) onceBest.set(matcher.rule_id, hit);
      } else {
        hits.push(hit);
      }
    }
  }
  hits.push(...onceBest.values());
  return hits;
}

// ---------------------------------------------------------------------------
// §1.4 dedup and §1.5 precedence
// ---------------------------------------------------------------------------

type Spanned = { rule_id: RuleId; start: number; end: number };

const overlaps = (a: Spanned, b: Spanned): boolean => a.start < b.end && b.start < a.end;
const width = (a: Spanned): number => a.end - a.start;

/** Same rule_id + overlapping spans → keep the wider. */
function dedup<T extends Spanned>(items: T[]): T[] {
  const kept: T[] = [];
  for (const item of items) {
    let replaced = false;
    for (let i = 0; i < kept.length; i++) {
      const k = kept[i]!;
      if (k.rule_id !== item.rule_id || !overlaps(k, item)) continue;
      if (width(item) > width(k)) kept[i] = item;
      replaced = true;
      break;
    }
    if (!replaced) kept.push(item);
  }
  return kept;
}

const SUPPRESSED_BY = new Map<RuleId, RuleId[]>();
for (const { winner, suppresses } of PRECEDENCE) {
  for (const loser of suppresses) {
    const arr = SUPPRESSED_BY.get(loser) ?? [];
    arr.push(winner);
    SUPPRESSED_BY.set(loser, arr);
  }
}

/** Drop a candidate when a higher-precedence rule fired on an overlapping span. */
function applyPrecedence<T extends Spanned>(items: T[]): T[] {
  return items.filter((item) => {
    const winners = SUPPRESSED_BY.get(item.rule_id);
    if (winners === undefined) return true;
    return !items.some((other) => winners.includes(other.rule_id) && overlaps(other, item));
  });
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export function runPatternPass(text: string): Candidate[] {
  const n = normalize(text);
  if (n.text.length === 0) return [];
  const windows = clauseWindows(n);
  const hits = evaluate(n, windows);

  type Work = Spanned & { hit: Hit };
  let work: Work[] = hits.map((hit) => ({
    rule_id: hit.matcher.rule_id,
    start: hit.window.start,
    end: hit.window.end,
    hit,
  }));
  work = dedup(work);
  work = applyPrecedence(work);

  const out: Candidate[] = work.map(({ rule_id, start, end, hit }) => {
    const windowText = n.text.slice(start, end);
    const orig = toOriginalSpan(n, start, end);
    return {
      rule_id,
      span: { start: orig.start, end: orig.end, page: pageOf(n, orig.start) },
      excerpt: buildExcerpt(windowText, hit.anchor),
      pattern_ids: hit.pattern_ids,
    };
  });

  out.sort((a, b) => a.span.start - b.span.start || a.span.end - b.span.end || (a.rule_id < b.rule_id ? -1 : a.rule_id > b.rule_id ? 1 : 0));
  return out;
}
