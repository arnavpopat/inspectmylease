/**
 * extract.ts — SCHEMA.md §8 step 1: text extraction and `DocumentMeta`.
 *
 * Handles native PDF text, DOCX, and pasted text. No images, no OCR.
 *
 * Every problem is an `ExtractionError` with a stable `code` and a message
 * written for the UI. Nothing here returns an empty or near-empty text that
 * would flow downstream into a zero-flag analysis: a scanned PDF, an empty
 * document, an unreadable file, and an oversized file all throw.
 *
 * Page structure survives extraction: PDF pages are joined with form feeds
 * (U+000C), which the normalizer turns into page numbers and paragraph
 * breaks. Line breaks inside a page are preserved so hyphenation joining
 * and heading detection work.
 *
 * `master_lease_attached` cannot be known from the bytes; it is always
 * false here and the caller sets it from the upload form.
 */

import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import mammoth from "mammoth";
import type { DocumentMeta, ExtractionMethod } from "./types";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type ExtractionErrorCode =
  | "scanned_pdf"
  | "encrypted_pdf"
  | "pdf_parse_failed"
  | "docx_parse_failed"
  | "empty_document"
  | "unsupported_type"
  | "file_too_large";

export class ExtractionError extends Error {
  override readonly name = "ExtractionError";
  constructor(
    readonly code: ExtractionErrorCode,
    message: string,
    /** What the user can do about it. */
    readonly hint: string,
    /** Underlying library message or diagnostic, for logs; never shown as-is. */
    readonly detail: string | null = null,
  ) {
    super(message);
  }
}

export const isExtractionError = (e: unknown): e is ExtractionError => e instanceof ExtractionError;

// ---------------------------------------------------------------------------
// Limits and thresholds
// ---------------------------------------------------------------------------

/** Uploads above this are refused before parsing. */
export const MAX_BYTES = 25 * 1024 * 1024;
/** Text beyond this is cut (at whitespace) and `truncated` is set. */
export const MAX_CHARS = 600_000;
/** A PDF averaging fewer non-space characters per page than this has no usable text layer. */
export const SCANNED_MIN_CHARS_PER_PAGE = 25;
/** Rough page estimate for formats without pages. */
export const WORDS_PER_PAGE_ESTIMATE = 500;

const PAGE_SEPARATOR = "\u000c";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ExtractedDocument {
  /** Original text for the pattern pass. PDF pages joined by U+000C. */
  text: string;
  document: DocumentMeta;
}

export type ExtractInput =
  | { kind: "pdf"; bytes: Uint8Array }
  | { kind: "docx"; bytes: Uint8Array }
  | { kind: "text"; text: string }
  /** Sniff the format from the bytes, with the filename as a tie-breaker. */
  | { kind: "auto"; bytes: Uint8Array; filename?: string };

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

const countWords = (text: string): number => {
  const m = text.match(/\S+/g);
  return m === null ? 0 : m.length;
};

const nonSpaceChars = (text: string): number => text.replace(/\s+/g, "").length;

function truncate(text: string): { text: string; truncated: boolean } {
  if (text.length <= MAX_CHARS) return { text, truncated: false };
  const cut = text.lastIndexOf(" ", MAX_CHARS);
  return { text: text.slice(0, cut > 0 ? cut : MAX_CHARS), truncated: true };
}

function meta(
  text: string,
  extraction_method: ExtractionMethod,
  page_count: number,
  extraction_confidence: number,
  truncated: boolean,
): DocumentMeta {
  return {
    page_count,
    word_count: countWords(text),
    extraction_method,
    extraction_confidence: Math.round(extraction_confidence * 100) / 100,
    truncated,
    master_lease_attached: false,
  };
}

function requireSize(bytes: Uint8Array): void {
  if (bytes.byteLength > MAX_BYTES) {
    throw new ExtractionError(
      "file_too_large",
      `This file is larger than ${Math.round(MAX_BYTES / 1024 / 1024)} MB.`,
      "Export a smaller PDF, or paste the lease text instead.",
    );
  }
}

const estimatePages = (text: string): number => Math.max(1, Math.ceil(countWords(text) / WORDS_PER_PAGE_ESTIMATE));

// ---------------------------------------------------------------------------
// Pasted text
// ---------------------------------------------------------------------------

export function extractPastedText(raw: string): ExtractedDocument {
  const normalizedNewlines = raw.replace(/\r\n?/g, "\n");
  if (normalizedNewlines.trim().length === 0) {
    throw new ExtractionError("empty_document", "The pasted text is empty.", "Paste the full text of the lease, including every numbered section.");
  }
  const { text, truncated } = truncate(normalizedNewlines);
  return { text, document: meta(text, "pasted_text", estimatePages(text), 1.0, truncated) };
}

// ---------------------------------------------------------------------------
// DOCX
// ---------------------------------------------------------------------------

export async function extractDocx(bytes: Uint8Array): Promise<ExtractedDocument> {
  requireSize(bytes);
  let value: string;
  try {
    const result = await mammoth.extractRawText({ buffer: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) });
    value = result.value;
  } catch (e) {
    throw new ExtractionError(
      "docx_parse_failed",
      "This file could not be read as a Word document.",
      "Re-save it as .docx from Word or Google Docs, export it as a PDF, or paste the text instead.",
      e instanceof Error ? e.message : String(e),
    );
  }
  if (value.trim().length === 0) {
    throw new ExtractionError(
      "empty_document",
      "This Word document contains no text.",
      "Check that the file is the lease itself and not a scanned image inserted into a document.",
    );
  }
  const { text, truncated } = truncate(value.replace(/\r\n?/g, "\n"));
  return { text, document: meta(text, "docx", estimatePages(text), 1.0, truncated) };
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

export interface TextItemLike {
  str: string;
  hasEOL: boolean;
  transform: number[];
  height: number;
}

/** Rebuild lines from positioned text items. A large vertical gap becomes a blank line. */
export function pageTextFromItems(items: readonly TextItemLike[]): string {
  let out = "";
  let lastY: number | null = null;
  let lastHeight = 0;
  let pendingEol = false;
  for (const item of items) {
    const y = item.transform[5] ?? 0;
    const height = item.height > 0 ? item.height : lastHeight;
    if (lastY !== null) {
      const dy = Math.abs(y - lastY);
      const unit = Math.max(height, lastHeight, 1);
      if (pendingEol) {
        if (dy > 1.8 * unit) out += "\n";
      } else if (dy > 0.5 * unit) {
        out += dy > 1.8 * unit ? "\n\n" : "\n";
      }
    }
    out += item.str;
    pendingEol = item.hasEOL;
    if (item.hasEOL) out += "\n";
    lastY = y;
    if (height > 0) lastHeight = height;
  }
  return out;
}

/**
 * Where pdfjs should load its worker from.
 *
 * pdfjs resolves the worker relative to its own module, which is correct
 * under plain Node and wrong under a bundler: the file is not copied next to
 * the compiled output, and every PDF then fails with "could not be read as a
 * PDF" in production while parsing fine on a laptop.
 *
 * Resolving it needs to know how the host was deployed, which this package
 * deliberately does not — it has no Node imports and must run wherever the
 * app runs. So the host passes the path in. Callers that are not bundled
 * need not call this at all.
 */
export function setPdfWorkerSrc(src: string): void {
  pdfjs.GlobalWorkerOptions.workerSrc = src;
}

export async function extractPdf(bytes: Uint8Array): Promise<ExtractedDocument> {
  requireSize(bytes);
  // pdfjs takes ownership of the buffer it is given (it is transferred to the
  // worker and left detached), so hand it a copy and keep the caller's bytes intact.
  const task = pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: false, verbosity: 0 });
  let doc: pdfjs.PDFDocumentProxy;
  try {
    doc = await task.promise;
  } catch (e) {
    const err = e as { name?: string; message?: string };
    if (err.name === "PasswordException") {
      throw new ExtractionError(
        "encrypted_pdf",
        "This PDF is password-protected.",
        "Remove the password (print to PDF, or use your PDF viewer's export) and upload it again.",
        err.message ?? null,
      );
    }
    throw new ExtractionError(
      "pdf_parse_failed",
      "This file could not be read as a PDF.",
      "Re-export it from the source application, or paste the lease text instead.",
      err.message ?? String(e),
    );
  }

  try {
    const pageCount = doc.numPages;
    if (pageCount === 0) {
      throw new ExtractionError("empty_document", "This PDF has no pages.", "Check that the file is the lease itself.");
    }
    const pages: string[] = [];
    for (let i = 1; i <= pageCount; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const items = content.items.flatMap((it) => ("str" in it ? [it as unknown as TextItemLike] : []));
      pages.push(pageTextFromItems(items));
    }

    const perPage = pages.map(nonSpaceChars);
    const total = perPage.reduce((a, b) => a + b, 0);
    if (total / pageCount < SCANNED_MIN_CHARS_PER_PAGE) {
      throw new ExtractionError(
        "scanned_pdf",
        "This PDF is a scan with no readable text.",
        "It contains page images rather than text. Ask for the original file, export a text version from the source application, or paste the lease text instead.",
        `${total} non-space characters across ${pageCount} page${pageCount === 1 ? "" : "s"}`,
      );
    }
    const pagesWithText = perPage.filter((n) => n >= SCANNED_MIN_CHARS_PER_PAGE).length;
    const confidence = pagesWithText / pageCount;

    const { text, truncated } = truncate(pages.join(PAGE_SEPARATOR));
    return { text, document: meta(text, "native_pdf", pageCount, confidence, truncated) };
  } finally {
    await task.destroy();
  }
}

// ---------------------------------------------------------------------------
// Sniffing and the entry point
// ---------------------------------------------------------------------------

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04]; // PK\x03\x04

function hasMagic(bytes: Uint8Array, magic: readonly number[], searchWithin = 0): boolean {
  const last = Math.min(bytes.length - magic.length, searchWithin);
  for (let off = 0; off <= last; off++) {
    let ok = true;
    for (let i = 0; i < magic.length; i++) {
      if (bytes[off + i] !== magic[i]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

export function sniffKind(bytes: Uint8Array, filename?: string): "pdf" | "docx" | "text" | null {
  if (hasMagic(bytes, PDF_MAGIC, 1024)) return "pdf";
  if (hasMagic(bytes, ZIP_MAGIC)) return "docx";
  const ext = filename?.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  if (ext === "pdf") return "pdf";
  if (ext === "docx") return "docx";
  if (ext === "doc") return null;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return "text";
  } catch {
    return null;
  }
}

export async function extract(input: ExtractInput): Promise<ExtractedDocument> {
  switch (input.kind) {
    case "text":
      return extractPastedText(input.text);
    case "pdf":
      return extractPdf(input.bytes);
    case "docx":
      return extractDocx(input.bytes);
    case "auto": {
      requireSize(input.bytes);
      const kind = sniffKind(input.bytes, input.filename);
      if (kind === "pdf") return extractPdf(input.bytes);
      if (kind === "docx") return extractDocx(input.bytes);
      if (kind === "text") return extractPastedText(new TextDecoder("utf-8").decode(input.bytes));
      throw new ExtractionError(
        "unsupported_type",
        "This file type is not supported.",
        "Upload a PDF or a .docx file, or paste the lease text.",
        input.filename ?? null,
      );
    }
  }
}
