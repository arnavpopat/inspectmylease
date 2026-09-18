import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { analyzeText } from "../src/analyze";
import {
  ExtractionError,
  MAX_BYTES,
  MAX_CHARS,
  SCANNED_MIN_CHARS_PER_PAGE,
  extract,
  extractDocx,
  extractPastedText,
  extractPdf,
  isExtractionError,
  pageTextFromItems,
  sniffKind,
} from "../src/extract";
import { buildDocx, buildPdf, buildZip } from "./builders";

const CLEAN = readFileSync(new URL("./fixtures/clean-lease.txt", import.meta.url), "utf8");
const CTX = { state: null, city: null, lease_type: "direct" as const, monthly_rent_cents: 240_000, deposit_cents: 480_000, term_months: 12, tenant_count: 2, already_signed: null, move_in_date: null };

async function expectError(p: Promise<unknown> | (() => unknown), code: ExtractionError["code"]): Promise<ExtractionError> {
  try {
    await (typeof p === "function" ? p() : p);
  } catch (e) {
    expect(isExtractionError(e)).toBe(true);
    const err = e as ExtractionError;
    expect(err.name).toBe("ExtractionError");
    expect(err.code).toBe(code);
    expect(err.message.length).toBeGreaterThan(0);
    expect(err.hint.length).toBeGreaterThan(0);
    return err;
  }
  throw new Error(`expected ExtractionError ${code}`);
}

// ---------------------------------------------------------------------------
// Pasted text
// ---------------------------------------------------------------------------

describe("extractPastedText", () => {
  it("populates DocumentMeta with confidence 1.0 and an estimated page count", () => {
    const { text, document } = extractPastedText(CLEAN);
    expect(text).toBe(CLEAN);
    expect(document).toEqual({
      page_count: Math.max(1, Math.ceil(document.word_count / 500)),
      word_count: CLEAN.split(/\s+/).filter(Boolean).length,
      extraction_method: "pasted_text",
      extraction_confidence: 1,
      truncated: false,
      master_lease_attached: false,
    });
  });

  it("normalizes CRLF and rejects empty input with a named error", async () => {
    expect(extractPastedText("a\r\nb\rc").text).toBe("a\nb\nc");
    const err = await expectError(() => extractPastedText("   \n\t "), "empty_document");
    expect(err.message).toBe("The pasted text is empty.");
  });

  it("truncates very long text at whitespace and flags it", () => {
    const long = ("word ").repeat(MAX_CHARS / 4);
    const { text, document } = extractPastedText(long);
    expect(document.truncated).toBe(true);
    expect(text.length).toBeLessThanOrEqual(MAX_CHARS);
    expect(text.endsWith("word")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

describe("extractPdf", () => {
  const threePage = buildPdf([
    { text: ["RESIDENTIAL LEASE", "", "1. RENT. Rent is $2,400 per month.", "Tenant shall indem-", "nify nobody; this is a clean lease."] },
    { text: ["2. TERM. The term is twelve months beginning October 1, 2026."] },
    { text: ["3. ENTRY. Landlord may enter the premises at any time without notice."] },
  ]);

  it("extracts text page by page, joined with form feeds, preserving line breaks", async () => {
    const { text, document } = await extractPdf(threePage);
    const pages = text.split("\f");
    expect(pages).toHaveLength(3);
    expect(pages[0]).toContain("1. RENT. Rent is $2,400 per month.\nTenant shall indem-\nnify nobody");
    expect(pages[2]).toContain("3. ENTRY.");
    expect(document).toMatchObject({ page_count: 3, extraction_method: "native_pdf", extraction_confidence: 1, truncated: false, master_lease_attached: false });
    expect(document.word_count).toBeGreaterThan(20);
  });

  it("feeds the pattern pass with correct page numbers on spans", async () => {
    const { text } = await extractPdf(threePage);
    const out = analyzeText({ text, context: CTX, document: { master_lease_attached: false } });
    const entry = out.flags.find((f) => f.rule_id === "ENTRY_NO_NOTICE");
    expect(entry).toBeDefined();
    expect(entry!.span.page).toBe(3);
    expect(text.slice(entry!.span.start, entry!.span.end)).toContain("at any time without notice");
  });

  it("rejects a scanned PDF (image pages, no text layer) with the specific message", async () => {
    const scanned = buildPdf([{ image: true }, { image: true }, { image: true }]);
    const err = await expectError(extractPdf(scanned), "scanned_pdf");
    expect(err.message).toBe("This PDF is a scan with no readable text.");
    expect(err.detail).toBe("0 non-space characters across 3 pages");
  });

  it("treats a mostly-image PDF with a stray line of text as scanned", async () => {
    const mostlyScanned = buildPdf([{ text: ["Page 1 of 4"] }, { image: true }, { image: true }, { image: true }]);
    await expectError(extractPdf(mostlyScanned), "scanned_pdf");
  });

  it("keeps a mostly-text PDF with one image page, lowering confidence", async () => {
    const pages = Array.from({ length: 9 }, (_, i) => ({ text: [`${i + 1}. Section ${i + 1}. This page has enough real text to count as readable content.`] }));
    const { document } = await extractPdf(buildPdf([...pages, { image: true }]));
    expect(document.page_count).toBe(10);
    expect(document.extraction_confidence).toBe(0.9);
  });

  it("rejects bytes that are not a PDF with a named error, never an empty result", async () => {
    const err = await expectError(extractPdf(new Uint8Array(Buffer.from("%PDF-1.4 but then nothing sensible"))), "pdf_parse_failed");
    expect(err.detail).toBeTruthy();
  });

  it("refuses oversized uploads before parsing", async () => {
    await expectError(extractPdf(new Uint8Array(MAX_BYTES + 1)), "file_too_large");
  });

  it("the scanned threshold is per page, so a one-page PDF with a sentence passes", async () => {
    const { document } = await extractPdf(buildPdf([{ text: ["This single page has more than twenty-five characters of text."] }]));
    expect(document.page_count).toBe(1);
    expect(SCANNED_MIN_CHARS_PER_PAGE).toBe(25);
  });
});

describe("pageTextFromItems", () => {
  const item = (str: string, y: number, hasEOL = false, height = 12) => ({ str, hasEOL, transform: [12, 0, 0, 12, 72, y], height });
  it("honors end-of-line flags and inserts breaks on vertical movement", () => {
    expect(pageTextFromItems([item("a", 700, true), item("b", 686)])).toBe("a\nb");
    expect(pageTextFromItems([item("a", 700), item("b", 686)])).toBe("a\nb");
    expect(pageTextFromItems([item("a", 700), item(" b", 700)])).toBe("a b");
  });
  it("turns a large vertical gap into a blank line", () => {
    expect(pageTextFromItems([item("a", 700), item("b", 640)])).toBe("a\n\nb");
    expect(pageTextFromItems([item("a", 700, true), item("b", 640)])).toBe("a\n\nb");
  });
});

// ---------------------------------------------------------------------------
// DOCX
// ---------------------------------------------------------------------------

describe("extractDocx", () => {
  it("extracts paragraphs with confidence 1.0", async () => {
    const { text, document } = await extractDocx(buildDocx(["1. RENT. Rent is due.", "2. ENTRY. Notice required."]));
    expect(text).toContain("1. RENT. Rent is due.\n\n2. ENTRY. Notice required.");
    expect(document).toMatchObject({ extraction_method: "docx", extraction_confidence: 1, truncated: false, page_count: 1, master_lease_attached: false });
    expect(document.word_count).toBe(9);
  });

  it("rejects a document with no text", async () => {
    await expectError(extractDocx(buildDocx([])), "empty_document");
  });

  it("rejects a zip that is not a Word document, and bytes that are not a zip", async () => {
    await expectError(extractDocx(buildZip([["hello.txt", "hi"]])), "docx_parse_failed");
    const err = await expectError(extractDocx(new Uint8Array(Buffer.from("garbage"))), "docx_parse_failed");
    expect(err.detail).toContain("central directory");
  });
});

// ---------------------------------------------------------------------------
// Sniffing and the entry point
// ---------------------------------------------------------------------------

describe("extract (auto)", () => {
  it("sniffs PDF, DOCX and UTF-8 text from bytes", () => {
    expect(sniffKind(buildPdf([{ text: ["x"] }]))).toBe("pdf");
    expect(sniffKind(buildDocx(["x"]))).toBe("docx");
    expect(sniffKind(new Uint8Array(Buffer.from("plain lease text")))).toBe("text");
    expect(sniffKind(new Uint8Array([0xff, 0xfe, 0x00, 0xc3, 0x28]))).toBeNull();
    expect(sniffKind(new Uint8Array(Buffer.from("x")), "lease.doc")).toBeNull();
  });

  it("routes each kind to the right extractor", async () => {
    expect((await extract({ kind: "auto", bytes: buildPdf([{ text: ["Enough text on this page to be readable."] }]) })).document.extraction_method).toBe("native_pdf");
    expect((await extract({ kind: "auto", bytes: buildDocx(["Some text."]) })).document.extraction_method).toBe("docx");
    expect((await extract({ kind: "auto", bytes: new Uint8Array(Buffer.from(CLEAN)) })).document.extraction_method).toBe("pasted_text");
    expect((await extract({ kind: "text", text: CLEAN })).document.extraction_method).toBe("pasted_text");
  });

  it("rejects unsupported bytes with a named error", async () => {
    const err = await expectError(extract({ kind: "auto", bytes: new Uint8Array([0xff, 0xfe, 0xc3, 0x28]), filename: "lease.bin" }), "unsupported_type");
    expect(err.detail).toBe("lease.bin");
  });

  it("never returns a result with empty text", async () => {
    for (const input of [
      { kind: "text" as const, text: "" },
      { kind: "auto" as const, bytes: new Uint8Array(0) },
      { kind: "docx" as const, bytes: buildDocx([]) },
      { kind: "pdf" as const, bytes: buildPdf([{ image: true }]) },
    ]) {
      await expect(extract(input)).rejects.toBeInstanceOf(ExtractionError);
    }
  });
});
