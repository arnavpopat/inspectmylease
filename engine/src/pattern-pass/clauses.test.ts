import { describe, expect, it } from "vitest";
import { clauseWindows, MAX_WINDOW_CHARS } from "./clauses";
import { normalize } from "./normalize";

const windowsOf = (src: string): string[] => {
  const n = normalize(src);
  return clauseWindows(n).map((w) => n.text.slice(w.start, w.end));
};

describe("clauseWindows", () => {
  it("splits at numbered and lettered headings at line starts", () => {
    const src = "1. RENT. Rent is due.\n2. DEPOSIT. A deposit is due.\n(a) It is refundable.\n12.3 Fees. A fee applies.\nARTICLE VII\nMisc.";
    expect(windowsOf(src)).toEqual([
      "1. RENT. Rent is due.",
      "2. DEPOSIT. A deposit is due.",
      "(a) It is refundable.",
      "12.3 Fees. A fee applies.",
      "ARTICLE VII Misc.",
    ]);
  });

  it("does not split on a bare number that begins a hard-wrapped line", () => {
    const src = "The term is\n12 months from the start date.";
    expect(windowsOf(src)).toEqual(["The term is 12 months from the start date."]);
  });

  it("does not split on (a) references mid-line", () => {
    const src = "Tenant shall (a) pay rent and (b) keep the unit clean.";
    expect(windowsOf(src)).toEqual([src]);
  });

  it("splits at blank lines", () => {
    const src = "First paragraph here.\n\nSecond paragraph here.\n\n\nThird.";
    expect(windowsOf(src)).toEqual(["First paragraph here.", "Second paragraph here.", "Third."]);
  });

  it("falls back to sentence boundaries only when a segment exceeds the cap", () => {
    const sentence = "Tenant agrees to the terms of this clause in full. ";
    const src = sentence.repeat(40); // ~2000 chars, no headings or blank lines
    const ws = windowsOf(src);
    expect(ws.length).toBeGreaterThan(1);
    for (const w of ws) {
      expect(w.length).toBeLessThanOrEqual(MAX_WINDOW_CHARS);
      expect(w.endsWith(".")).toBe(true);
      expect(w.startsWith("Tenant")).toBe(true);
    }
    expect(ws.join(" ")).toBe(src.trim());
  });

  it("hard-cuts a single giant sentence at a space, never mid-word", () => {
    const src = ("word ".repeat(400)).trim(); // 1999 chars, one sentence
    const ws = windowsOf(src);
    expect(ws.length).toBe(2);
    for (const w of ws) {
      expect(w.length).toBeLessThanOrEqual(MAX_WINDOW_CHARS);
      expect(w.startsWith("word")).toBe(true);
      expect(w.endsWith("word")).toBe(true);
    }
  });

  it("windows tile the text without overlap and in order", () => {
    const src = "1. A.\nB b b.\n\nC c.\n(a) D.";
    const n = normalize(src);
    const ws = clauseWindows(n);
    for (let i = 1; i < ws.length; i++) expect(ws[i]!.start).toBeGreaterThanOrEqual(ws[i - 1]!.end);
  });

  it("re-joins lines that a PDF separated with blank lines mid-sentence", () => {
    const src = "36. NOTICE. Except when notice or demand is required\n\nby statute, you waive any notice and demand for\n\nperformance from us if you default. Written notice\n\nto our managers constitutes notice to us.\n\n37. PAYMENT. Rent is due on the first.";
    expect(windowsOf(src)).toEqual([
      "36. NOTICE. Except when notice or demand is required by statute, you waive any notice and demand for performance from us if you default. Written notice to our managers constitutes notice to us.",
      "37. PAYMENT. Rent is due on the first.",
    ]);
  });

  it("folds a heading-only paragraph into the clause that follows it", () => {
    const src = "CRIME/DRUG FREE HOUSING ADDENDUM\n\n1. Resident and guests shall not engage in criminal activity on the premises.\n\n2. Any violation is grounds for termination.";
    const ws = windowsOf(src);
    expect(ws[0]).toBe("CRIME/DRUG FREE HOUSING ADDENDUM 1. Resident and guests shall not engage in criminal activity on the premises.");
    expect(ws).toHaveLength(2);
  });

  it("still splits at blank lines that end a sentence", () => {
    expect(windowsOf("First paragraph here.\n\nSecond paragraph here.")).toEqual(["First paragraph here.", "Second paragraph here."]);
  });

  it("never merges across a page break, even after an all-caps line", () => {
    const src = "2. DOOR. ZQX-COBALT-DOOR-SENTENCE-123\f7. ENTRY. Landlord may enter at any time.";
    expect(windowsOf(src)).toEqual(["2. DOOR. ZQX-COBALT-DOOR-SENTENCE-123", "7. ENTRY. Landlord may enter at any time."]);
    const mid = "Except when notice is required\fby statute, you waive notice.";
    expect(windowsOf(mid)).toEqual(["Except when notice is required", "by statute, you waive notice."]);
  });

  it("returns nothing for empty or whitespace-only text", () => {
    expect(windowsOf("")).toEqual([]);
    expect(windowsOf("   \n\n  ")).toEqual([]);
  });
});
