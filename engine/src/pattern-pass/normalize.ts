/**
 * normalize.ts — RULES.md §1.1 text normalization with an offset map back
 * to the original text.
 *
 * Steps, in spec order:
 *   1. Unicode NFKC (applied per code point, so every output char traces to
 *      exactly one source code point).
 *   2. Collapse whitespace runs to a single space; strip soft hyphens and
 *      line-break hyphenation (`inden-\ntify` → `indemnify`).
 *   3. Lowercasing is NOT applied. Every pattern primitive carries the `i`
 *      flag, and lowercasing can change string length for some code points,
 *      which would complicate the offset map for no matching benefit.
 *      Original casing is therefore preserved, which is also what `excerpt`
 *      needs.
 *   4. Smart quotes and dashes → ASCII.
 *   5. Strip page headers/footers that repeat on >60% of pages. Pages are
 *      delimited by form feeds (U+000C); with no form feeds there is one
 *      page and nothing is stripped.
 *
 * Section numbers are never stripped (they drive clause boundaries).
 *
 * Offset map: for normalized index i, `starts[i]` is the original code-unit
 * offset the character came from and `ends[i]` is the exclusive end of that
 * source. A collapsed whitespace run maps its single space to the run's
 * first character. Use `toOriginalSpan` to convert a normalized [start, end)
 * range back to original offsets.
 */

export interface NormalizedText {
  /** Normalized text used for matching and excerpts. Original casing preserved. */
  text: string;
  /** starts[i] = original offset of the source of normalized char i. */
  starts: Int32Array;
  /** ends[i] = exclusive original end offset of the source of normalized char i. */
  ends: Int32Array;
  /** Normalized indices of collapsed spaces whose source run contained a newline. */
  lineBreaks: ReadonlySet<number>;
  /** Normalized indices of collapsed spaces whose source run was a blank line, form feed, or stripped header/footer. */
  paragraphBreaks: ReadonlySet<number>;
  /** Normalized indices of collapsed spaces whose source run contained a form feed (a page break). */
  pageBreaks: ReadonlySet<number>;
  /** Original offsets at which each page starts. Length 1 when the text has no form feeds. */
  pageStarts: readonly number[];
}

const SMART_MAP: Readonly<Record<string, string>> = {
  "‘": "'", "’": "'", "‚": "'", "‛": "'", "′": "'",
  "“": '"', "”": '"', "„": '"', "‟": '"', "″": '"',
  "‐": "-", "‑": "-", "‒": "-", "–": "-", "—": "-", "―": "-", "−": "-",
};
const SMART_RE = /[‘’‚‛′“”„‟″‐‑‒–—―−]/g;

const FORM_FEED = 0x0c;
const HYPHEN = 0x2d;
const SOFT_HYPHEN = 0xad;

const WS = /\s/u;
const HORIZONTAL_WS = /[ \t ]/;
const LETTER = /\p{L}/u;
const LOWER = /\p{Ll}/u;

type Range = readonly [start: number, end: number];

/** Header/footer detection key: case-folded, whitespace-collapsed, digits → '#'. */
function lineKey(line: string): string {
  return line.trim().toLowerCase().replace(/\s+/g, " ").replace(/\d+/g, "#");
}

/**
 * §1.1 step 5. Returns original [start, end) ranges of the first and last
 * non-blank line of each page whose key repeats on more than 60% of pages.
 */
export function repeatedHeaderFooterRanges(original: string): Range[] {
  const pages: Range[] = [];
  let pageStart = 0;
  for (let i = 0; i < original.length; i++) {
    if (original.charCodeAt(i) === FORM_FEED) {
      pages.push([pageStart, i]);
      pageStart = i + 1;
    }
  }
  pages.push([pageStart, original.length]);
  if (pages.length < 2) return [];

  // First and last non-blank line of each page, as original ranges.
  const edgeLines: { key: string; range: Range }[][] = pages.map(([ps, pe]) => {
    const lines: { key: string; range: Range }[] = [];
    let ls = ps;
    for (let i = ps; i <= pe; i++) {
      if (i === pe || original[i] === "\n") {
        const raw = original.slice(ls, i);
        if (raw.trim().length > 0) lines.push({ key: lineKey(raw), range: [ls, i] });
        ls = i + 1;
      }
    }
    if (lines.length === 0) return [];
    if (lines.length === 1) return [lines[0]!];
    return [lines[0]!, lines[lines.length - 1]!];
  });

  const pageCount = new Map<string, number>();
  for (const lines of edgeLines) {
    for (const key of new Set(lines.map((l) => l.key))) {
      pageCount.set(key, (pageCount.get(key) ?? 0) + 1);
    }
  }
  const threshold = pages.length * 0.6;
  const out: Range[] = [];
  for (const lines of edgeLines) {
    for (const l of lines) {
      if ((pageCount.get(l.key) ?? 0) > threshold) out.push(l.range);
    }
  }
  out.sort((a, b) => a[0] - b[0]);
  return out;
}

export function normalize(original: string): NormalizedText {
  const deleted = repeatedHeaderFooterRanges(original);
  const pageStarts: number[] = [0];
  for (let i = 0; i < original.length; i++) {
    if (original.charCodeAt(i) === FORM_FEED) pageStarts.push(i + 1);
  }

  const n = original.length;
  const chars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  const lineBreaks = new Set<number>();
  const paragraphBreaks = new Set<number>();
  const pageBreaks = new Set<number>();

  // Pending whitespace run.
  let ws: { start: number; newlines: number; hard: boolean; page: boolean } | null = null;
  let d = 0; // cursor into `deleted`

  const emit = (ch: string, s: number, e: number): void => {
    chars.push(ch);
    starts.push(s);
    ends.push(e);
  };

  const flushWs = (): void => {
    if (ws === null) return;
    // Leading whitespace is dropped; nothing has been emitted yet.
    if (chars.length > 0) {
      const idx = chars.length;
      emit(" ", ws.start, ws.start + 1);
      if (ws.newlines > 0 || ws.hard) lineBreaks.add(idx);
      if (ws.newlines >= 2 || ws.hard) paragraphBreaks.add(idx);
      if (ws.page) pageBreaks.add(idx);
    }
    ws = null;
  };

  const noteWs = (at: number, newline: boolean, hard: boolean, page = false): void => {
    if (ws === null) ws = { start: at, newlines: 0, hard: false, page: false };
    if (newline) ws.newlines += 1;
    if (hard) ws.hard = true;
    if (page) ws.page = true;
  };

  const lastEmittedIsLetter = (): boolean =>
    chars.length > 0 && LETTER.test(chars[chars.length - 1]!);

  /** Deleted range containing or starting at `i`, if any. */
  const deletedAt = (i: number, from: number): Range | null => {
    let k = from;
    while (k < deleted.length && deleted[k]![1] <= i) k++;
    const r = deleted[k];
    return r !== undefined && i >= r[0] ? r : null;
  };

  /**
   * Line-break hyphenation lookahead from a hyphen at `i`: skip horizontal
   * whitespace, require at least one newline (stripped header/footer lines
   * count as newlines), skip the rest of the whitespace, and return the index
   * of the next visible character if it is a lowercase letter.
   */
  const hyphenationJoinTarget = (i: number): number | null => {
    let j = i + 1;
    let k = d;
    let sawNewline = false;
    while (j < n) {
      const del = deletedAt(j, k);
      if (del !== null) {
        sawNewline = true;
        j = del[1];
        continue;
      }
      const c = original[j]!;
      if (c === "\n" || c === "\r") {
        sawNewline = true;
        j++;
      } else if (sawNewline ? WS.test(c) : HORIZONTAL_WS.test(c)) {
        j++;
      } else {
        break;
      }
      while (k < deleted.length && deleted[k]![1] <= j) k++;
    }
    if (!sawNewline || j >= n) return null;
    return LOWER.test(original[j]!) ? j : null;
  };

  let i = 0;
  while (i < n) {
    while (d < deleted.length && deleted[d]![1] <= i) d++;
    const del = deleted[d];
    if (del !== undefined && i >= del[0]) {
      noteWs(i, false, true);
      i = del[1];
      continue;
    }

    const cp = original.codePointAt(i)!;
    const len = cp > 0xffff ? 2 : 1;
    const ch = original.slice(i, i + len);

    if (cp === FORM_FEED) {
      noteWs(i, false, true, true);
      i += len;
      continue;
    }
    if (WS.test(ch)) {
      const isNewline = ch === "\n" || (ch === "\r" && original[i + 1] !== "\n");
      noteWs(i, isNewline, false);
      i += len;
      continue;
    }

    if (cp === HYPHEN || cp === SOFT_HYPHEN) {
      if (ws === null && lastEmittedIsLetter()) {
        const target = hyphenationJoinTarget(i);
        if (target !== null) {
          i = target; // drop the hyphen and the line break; join the word
          continue;
        }
      }
      if (cp === SOFT_HYPHEN) {
        i += len; // stray soft hyphen: invisible, drop it
        continue;
      }
    }

    flushWs();
    const mapped = ch.normalize("NFKC").replace(SMART_RE, (m) => SMART_MAP[m] ?? m);
    for (let k = 0; k < mapped.length; k++) emit(mapped[k]!, i, i + len);
    i += len;
  }
  // Trailing whitespace is dropped.

  return {
    text: chars.join(""),
    starts: Int32Array.from(starts),
    ends: Int32Array.from(ends),
    lineBreaks,
    paragraphBreaks,
    pageBreaks,
    pageStarts,
  };
}

/** Convert a normalized [start, end) range to original offsets. */
export function toOriginalSpan(
  n: NormalizedText,
  start: number,
  end: number,
): { start: number; end: number } {
  if (end <= start) {
    const at = n.starts[Math.min(start, n.text.length - 1)] ?? 0;
    return { start: at, end: at };
  }
  return { start: n.starts[start]!, end: n.ends[end - 1]! };
}

/** 1-based page number for an original offset, or null when the text has no page breaks. */
export function pageOf(n: NormalizedText, originalOffset: number): number | null {
  if (n.pageStarts.length < 2) return null;
  let page = 0;
  for (const ps of n.pageStarts) {
    if (ps <= originalOffset) page++;
    else break;
  }
  return Math.max(1, page);
}
