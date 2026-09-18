/**
 * clauses.ts — RULES.md §1.2 clause-window detection.
 *
 * A clause window is the span between clause boundaries, capped at 1,200
 * characters. Boundary heuristics, in priority order:
 *   1. Numbered or lettered section headings at the start of a line
 *      (`12.`, `12.3`, `(a)`, `ARTICLE VII`).
 *   2. Blank lines (double newline) in the pre-normalized text.
 *   3. Sentence boundaries, only when a segment produced by 1 and 2 is still
 *      longer than the cap.
 * A single sentence longer than the cap is hard-cut at the last space before
 * the cap.
 *
 * All offsets are into `NormalizedText.text`.
 */

import type { NormalizedText } from "./normalize";

export interface ClauseWindow {
  /** Inclusive start, normalized offset. */
  start: number;
  /** Exclusive end, normalized offset. */
  end: number;
}

export const MAX_WINDOW_CHARS = 1200;

/**
 * Heading shapes, tested at a line start. Bare numbers must carry a dot or
 * dotted sub-level so a hard-wrapped line beginning "12 months" is not a
 * boundary.
 */
const HEADING_AT_LINE_START =
  /^(?:(?:article|section|sec\.|§)\s*(?:\d+|[ivxlc]+)\b\.?|\d{1,2}(?:\.\d{1,2})+\.?|\d{1,2}\.|\(\s?(?:[a-z]|[ivx]{1,5}|\d{1,2})\s?\)|[a-z]\.)(?=\s)/i;

/** Sentence terminator followed by whitespace. */
const SENTENCE_END = /[.!?;:](?=\s)/g;

function trimRange(text: string, start: number, end: number): ClauseWindow | null {
  let s = start;
  let e = end;
  while (s < e && text[s] === " ") s++;
  while (e > s && text[e - 1] === " ") e--;
  return e > s ? { start: s, end: e } : null;
}

/** Positions in `text` where a line begins (after a collapsed whitespace run that contained a newline). */
function lineStarts(n: NormalizedText): number[] {
  const out: number[] = [0];
  for (const idx of n.lineBreaks) out.push(idx + 1);
  out.sort((a, b) => a - b);
  return out;
}

/** Strong boundaries: heading starts and positions after paragraph breaks. */
export function strongBoundaries(n: NormalizedText): number[] {
  const set = new Set<number>([0, n.text.length]);
  for (const idx of n.paragraphBreaks) set.add(idx + 1);
  for (const ls of lineStarts(n)) {
    if (ls >= n.text.length) continue;
    // Only inspect a bounded slice; headings are short.
    if (HEADING_AT_LINE_START.test(n.text.slice(ls, ls + 40))) set.add(ls);
  }
  return [...set].sort((a, b) => a - b);
}

/** Split an over-long segment at sentence ends, packing sentences up to the cap. */
function splitBySentences(text: string, start: number, end: number): ClauseWindow[] {
  const slice = text.slice(start, end);
  const cuts: number[] = [];
  SENTENCE_END.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SENTENCE_END.exec(slice)) !== null) {
    cuts.push(start + m.index + 1); // position just after the terminator
  }
  const pieces: ClauseWindow[] = [];
  let pieceStart = start;
  let lastCut = start;
  for (const cut of [...cuts, end]) {
    if (cut - pieceStart > MAX_WINDOW_CHARS && lastCut > pieceStart) {
      pieces.push({ start: pieceStart, end: lastCut });
      pieceStart = lastCut;
    }
    lastCut = cut;
  }
  if (end > pieceStart) pieces.push({ start: pieceStart, end });

  // Any piece still over the cap is a single giant sentence: hard-cut at spaces.
  const out: ClauseWindow[] = [];
  for (const p of pieces) {
    let s = p.start;
    while (p.end - s > MAX_WINDOW_CHARS) {
      const limit = s + MAX_WINDOW_CHARS;
      const sp = text.lastIndexOf(" ", limit);
      const cut = sp > s ? sp : limit;
      out.push({ start: s, end: cut });
      s = cut;
    }
    out.push({ start: s, end: p.end });
  }
  return out;
}

/** A segment that stops mid-sentence (no terminal punctuation). */
const endsMidSentence = (t: string): boolean => !/[.!?;:"'\u201d\u2019)\]]\s*$/.test(t);
/** A segment that is only a heading: short, no lowercase letters, and not closed by sentence punctuation. */
const isHeadingOnly = (t: string): boolean => t.length <= 60 && !/\p{Ll}/u.test(t) && endsMidSentence(t);
/** Does a segment start like a numbered/lettered heading? (Same shapes as the boundary detector.) */
const startsWithHeading = (t: string): boolean => HEADING_AT_LINE_START.test(t.slice(0, 40));

/**
 * Merge segments that the boundary pass split too finely. Many PDFs put a
 * blank line after every printed line, which turns each line into its own
 * "paragraph"; and an addendum title is not a clause by itself. A segment
 * joins the next one when it is heading-only, or when it stops
 * mid-sentence and the next segment does not begin a new numbered clause.
 */
function mergeFragments(text: string, segs: ClauseWindow[], pageBreaks: readonly number[]): ClauseWindow[] {
  const out: ClauseWindow[] = [];
  let cur: ClauseWindow | null = null;
  let pb = 0;
  for (const seg of segs) {
    if (cur === null) { cur = { ...seg }; continue; }
    // A page break between the two segments is a hard boundary: never merge across it.
    while (pb < pageBreaks.length && pageBreaks[pb]! < cur.end) pb++;
    const crossesPage = pb < pageBreaks.length && pageBreaks[pb]! < seg.start;
    const curText = text.slice(cur.start, cur.end);
    const nextText = text.slice(seg.start, seg.end);
    const join = !crossesPage && (isHeadingOnly(curText) || (endsMidSentence(curText) && !startsWithHeading(nextText)));
    if (join && seg.end - cur.start <= MAX_WINDOW_CHARS * 2) cur.end = seg.end;
    else { out.push(cur); cur = { ...seg }; }
  }
  if (cur !== null) out.push(cur);
  return out;
}

export function clauseWindows(n: NormalizedText): ClauseWindow[] {
  const text = n.text;
  const bounds = strongBoundaries(n);
  const segs: ClauseWindow[] = [];
  for (let b = 0; b + 1 < bounds.length; b++) {
    const seg = trimRange(text, bounds[b]!, bounds[b + 1]!);
    if (seg !== null) segs.push(seg);
  }
  const out: ClauseWindow[] = [];
  const pageBreaks = [...n.pageBreaks].sort((a, b) => a - b);
  for (const seg of mergeFragments(text, segs, pageBreaks)) {
    if (seg.end - seg.start <= MAX_WINDOW_CHARS) {
      out.push(seg);
      continue;
    }
    for (const piece of splitBySentences(text, seg.start, seg.end)) {
      const w = trimRange(text, piece.start, piece.end);
      if (w !== null) out.push(w);
    }
  }
  return out;
}
