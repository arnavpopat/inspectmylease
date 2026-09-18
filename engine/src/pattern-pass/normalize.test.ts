import { describe, expect, it } from "vitest";
import { normalize, pageOf, repeatedHeaderFooterRanges, toOriginalSpan } from "./normalize";

/** Original text covered by the normalized range [s, e). */
function back(original: string, s: number, e: number): string {
  const n = normalize(original);
  const o = toOriginalSpan(n, s, e);
  return original.slice(o.start, o.end);
}

/** Normalized range of the first occurrence of `needle` in normalized text. */
function findN(original: string, needle: string): [number, number] {
  const n = normalize(original);
  const i = n.text.indexOf(needle);
  if (i === -1) throw new Error(`"${needle}" not in normalized text: ${JSON.stringify(n.text)}`);
  return [i, i + needle.length];
}

describe("normalize — offset map", () => {
  it("is the identity on already-clean ASCII", () => {
    const src = "Tenant shall pay rent.";
    const n = normalize(src);
    expect(n.text).toBe(src);
    for (let i = 0; i < src.length; i++) {
      expect(n.starts[i]).toBe(i);
      expect(n.ends[i]).toBe(i + 1);
    }
  });

  it("collapses whitespace runs and maps the space to the run's first char", () => {
    const src = "a   \t\n  b";
    const n = normalize(src);
    expect(n.text).toBe("a b");
    expect(n.starts[1]).toBe(1);
    expect(n.ends[1]).toBe(2);
    expect(n.starts[2]).toBe(8);
    const [s, e] = findN(src, "b");
    expect(back(src, s, e)).toBe("b");
  });

  it("maps a span across collapsed whitespace back to the full original run", () => {
    const src = "hold  the\n\n   Landlord harmless";
    const [s, e] = findN(src, "hold the Landlord harmless");
    expect(back(src, s, e)).toBe(src);
  });

  it("drops leading and trailing whitespace without breaking offsets", () => {
    const src = "\n\n  Rent is due.  \n";
    const n = normalize(src);
    expect(n.text).toBe("Rent is due.");
    expect(n.starts[0]).toBe(4);
    const [s, e] = findN(src, "due");
    expect(back(src, s, e)).toBe("due");
  });

  it("joins line-break hyphenation and maps the joined word to its full original span", () => {
    const src = "Tenant shall inden-\ntify Landlord.";
    const n = normalize(src);
    expect(n.text).toBe("Tenant shall indentify Landlord.");
    const [s, e] = findN(src, "indentify");
    expect(back(src, s, e)).toBe("inden-\ntify");
    // Chars after the join still map to their own positions.
    const [ls, le] = findN(src, "Landlord");
    expect(back(src, ls, le)).toBe("Landlord");
  });

  it("joins hyphenation across CRLF and indentation", () => {
    const src = "indem-  \r\n    nify";
    const n = normalize(src);
    expect(n.text).toBe("indemnify");
    expect(back(src, 0, 9)).toBe(src);
  });

  it("does not join a hyphen at line end when the next line starts uppercase or a digit", () => {
    expect(normalize("Landlord-\nTenant").text).toBe("Landlord- Tenant");
    expect(normalize("Suite-\n12").text).toBe("Suite- 12");
  });

  it("keeps a hyphen that is not at a line end", () => {
    expect(normalize("month-to-month").text).toBe("month-to-month");
    expect(normalize("re-let the unit").text).toBe("re-let the unit");
  });

  it("strips soft hyphens, including at line breaks", () => {
    const a = "indem­nify";
    expect(normalize(a).text).toBe("indemnify");
    expect(back(a, 0, 9)).toBe(a);
    const b = "indem­\nnify";
    expect(normalize(b).text).toBe("indemnify");
    expect(back(b, 0, 9)).toBe(b);
  });

  it("applies NFKC and maps expanded chars to the single source code point", () => {
    const src = "deﬁned"; // "ﬁ" ligature
    const n = normalize(src);
    expect(n.text).toBe("defined");
    expect(n.starts[2]).toBe(2);
    expect(n.starts[3]).toBe(2);
    expect(n.ends[2]).toBe(3);
    expect(n.ends[3]).toBe(3);
    const [s, e] = findN(src, "defined");
    expect(back(src, s, e)).toBe(src);
  });

  it("normalizes smart quotes and dashes to ASCII, preserving offsets", () => {
    const src = "Tenant’s “guests” — all of them";
    const n = normalize(src);
    expect(n.text).toBe("Tenant's \"guests\" - all of them");
    const [s, e] = findN(src, "\"guests\"");
    expect(back(src, s, e)).toBe("“guests”");
  });

  it("maps astral (surrogate pair) characters as two code units to one source", () => {
    const src = "a😀b";
    const n = normalize(src);
    expect(n.text).toBe(src);
    expect(n.starts[1]).toBe(1);
    expect(n.starts[2]).toBe(1);
    expect(n.ends[2]).toBe(3);
    expect(n.starts[3]).toBe(3);
  });

  it("preserves original casing", () => {
    expect(normalize("HOLD HARMLESS").text).toBe("HOLD HARMLESS");
  });

  it("does not strip section numbers", () => {
    expect(normalize("12.3 Late Fees.\n(a) A fee").text).toBe("12.3 Late Fees. (a) A fee");
  });

  it("round-trips every non-space char for a mixed document", () => {
    const src = "1. RENT.\n\n  The   Tenant’s rent is $2,400 per\r\nmonth, due on the “first”.\n\n2. DEPOSIT.\nA secu-\nrity deposit of $4,800.";
    const n = normalize(src);
    for (let i = 0; i < n.text.length; i++) {
      const ch = n.text[i]!;
      const s = n.starts[i]!;
      const e = n.ends[i]!;
      expect(s).toBeLessThan(e);
      expect(e).toBeLessThanOrEqual(src.length);
      if (ch === " ") {
        expect(/\s/.test(src[s]!)).toBe(true);
      } else if (/[A-Za-z0-9.$,]/.test(ch)) {
        expect(src[s]).toBe(ch);
      }
    }
    // Monotonic non-decreasing starts.
    for (let i = 1; i < n.text.length; i++) expect(n.starts[i]!).toBeGreaterThanOrEqual(n.starts[i - 1]!);
    const [s, e] = findN(src, "security deposit");
    expect(back(src, s, e)).toBe("secu-\nrity deposit");
  });

  it("toOriginalSpan on an empty range returns a zero-width span", () => {
    const n = normalize("abc");
    expect(toOriginalSpan(n, 1, 1)).toEqual({ start: 1, end: 1 });
  });
});

describe("normalize — line and paragraph breaks", () => {
  it("records line breaks and paragraph breaks at the collapsed space", () => {
    const src = "one\ntwo\n\nthree \f four";
    const n = normalize(src);
    expect(n.text).toBe("one two three four");
    expect([...n.lineBreaks].sort((a, b) => a - b)).toEqual([3, 7, 13]);
    expect([...n.paragraphBreaks].sort((a, b) => a - b)).toEqual([7, 13]);
  });

  it("treats a lone CR as a newline but CRLF as one", () => {
    const n = normalize("a\r\nb\rc");
    expect(n.text).toBe("a b c");
    expect(n.lineBreaks.has(1)).toBe(true);
    expect(n.lineBreaks.has(3)).toBe(true);
    expect(n.paragraphBreaks.size).toBe(0);
  });
});

describe("normalize — pages and repeated headers/footers", () => {
  const page = (num: number, body: string): string => `ACME PROPERTY MANAGEMENT\n${body}\nPage ${num} of 3\n`;
  const src = [page(1, "1. RENT. Rent is due monthly."), page(2, "2. DEPOSIT. A security deposit is required."), page(3, "3. ENTRY. Landlord may enter.")].join("\f");

  it("detects lines repeating on more than 60% of pages, ignoring digits", () => {
    const ranges = repeatedHeaderFooterRanges(src);
    const stripped = ranges.map(([s, e]) => src.slice(s, e));
    expect(stripped).toEqual([
      "ACME PROPERTY MANAGEMENT", "Page 1 of 3",
      "ACME PROPERTY MANAGEMENT", "Page 2 of 3",
      "ACME PROPERTY MANAGEMENT", "Page 3 of 3",
    ]);
  });

  it("strips them from the normalized text and keeps offsets for what remains", () => {
    const n = normalize(src);
    expect(n.text).toBe("1. RENT. Rent is due monthly. 2. DEPOSIT. A security deposit is required. 3. ENTRY. Landlord may enter.");
    const [s, e] = findN(src, "Landlord may enter");
    expect(back(src, s, e)).toBe("Landlord may enter");
    // Stripped lines become paragraph breaks.
    expect(n.paragraphBreaks.has(n.text.indexOf(" 2. DEPOSIT"))).toBe(true);
  });

  it("does not strip on a single page or when the line repeats on 60% or fewer pages", () => {
    expect(repeatedHeaderFooterRanges("Header\nbody\nFooter")).toEqual([]);
    const five = ["H\na", "H\nb", "H\nc", "x\nd", "y\ne"].join("\f"); // H on 3/5 = 60%, not > 60%
    expect(repeatedHeaderFooterRanges(five)).toEqual([]);
  });

  it("reports 1-based pages from form feeds, null without them", () => {
    const n = normalize(src);
    expect(n.pageStarts.length).toBe(3);
    const [s] = findN(src, "3. ENTRY");
    expect(pageOf(n, n.starts[s]!)).toBe(3);
    expect(pageOf(n, 0)).toBe(1);
    expect(pageOf(normalize("no pages here"), 3)).toBeNull();
  });

  it("joins hyphenation across a stripped footer/header page break", () => {
    const doc = "Footer\nTenant shall indem-\nFooter\fFooter\nnify Landlord.\nFooter";
    const n = normalize(doc);
    expect(n.text).toBe("Tenant shall indemnify Landlord.");
    const [s, e] = findN(doc, "indemnify");
    expect(back(doc, s, e)).toBe("indem-\nFooter\fFooter\nnify");
  });
});
