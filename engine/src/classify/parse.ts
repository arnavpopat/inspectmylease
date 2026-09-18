/**
 * classify/parse.ts — strict validation of a batch response.
 *
 * Anything that is not exactly the §7.1 shape for the pass that asked, and
 * aligned to the batch, is `MalformedResponse`. The orchestrator retries
 * once on that, then falls back to templates (§7.3).
 *
 * Both passes share the alignment machinery and differ only in the fields
 * they accept, so a decision answer can never be read as prose or the other
 * way round: each parser rejects the other's fields as unexpected.
 */

import { CLASSIFICATION_ENUM } from "./prompt";
import type { ClassificationRequest, Decision, Prose, ProseRequest } from "./types";

export class MalformedResponse extends Error {
  override readonly name = "MalformedResponse";
}

const DECISION_KEYS = ["index", "confirmed", "classification", "one_way", "has_cap", "extracted_values", "confidence"] as const;
const PROSE_KEYS = ["index", "headline", "plain_english", "why_it_matters", "worst_case_note"] as const;
const VALUE_KEYS = ["days", "multiple", "amount_cents", "percent"] as const;
const CONFIDENCE = new Set(["high", "medium", "low"]);
const ENUM = new Set(CLASSIFICATION_ENUM);

const fail = (i: number, msg: string): never => {
  throw new MalformedResponse(`item ${i}: ${msg}`);
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Strip code fences a model may add despite instructions; nothing else is tolerated. */
export function stripFences(text: string): string {
  const t = text.trim();
  const m = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(t);
  return m !== null ? m[1]! : t;
}

function numberOrNull(v: unknown, i: number, key: string): number | null {
  if (v === null) return null;
  if (typeof v === "number" && Number.isFinite(v)) return v;
  return fail(i, `extracted_values.${key} must be a finite number or null`);
}

/** Exactly these fields, no more and no fewer. `index` may be supplied by position. */
function checkKeys(raw: Record<string, unknown>, allowed: readonly string[], i: number): void {
  for (const k of Object.keys(raw)) if (!allowed.includes(k)) fail(i, `unexpected field "${k}"`);
  for (const k of allowed) if (k !== "index" && !(k in raw)) fail(i, `missing field "${k}"`);
}

export function parseDecisionItem(raw: unknown, req: ClassificationRequest, i: number): Decision {
  if (!isPlainObject(raw)) return fail(i, "not an object");
  checkKeys(raw, DECISION_KEYS, i);

  for (const k of ["confirmed", "one_way", "has_cap"] as const) {
    if (typeof raw[k] !== "boolean") fail(i, `${k} must be boolean`);
  }
  if (typeof raw["classification"] !== "string") fail(i, "classification must be a string");
  const confidence = raw["confidence"];
  if (typeof confidence !== "string" || !CONFIDENCE.has(confidence)) fail(i, "confidence must be high|medium|low");

  const classification = raw["classification"] as string;
  let confirmed = raw["confirmed"] as boolean;
  if (!ENUM.has(classification)) fail(i, `classification "${classification}" is not in the enum`);
  // The model may decide the span is really a different rule's risk. That is
  // a rejection of THIS candidate (the other rule has its own candidate on
  // the span if it fired), not a malformed batch.
  const expected = req.rule_id.toLowerCase();
  if (classification !== expected) confirmed = false;

  const ev = raw["extracted_values"];
  if (!isPlainObject(ev)) return fail(i, "extracted_values must be an object");
  for (const k of Object.keys(ev)) if (!(VALUE_KEYS as readonly string[]).includes(k)) fail(i, `unexpected extracted_values.${k}`);
  for (const k of VALUE_KEYS) if (!(k in ev)) fail(i, `missing extracted_values.${k}`);

  return {
    index: req.index,
    confirmed,
    classification,
    one_way: raw["one_way"] as boolean,
    has_cap: raw["has_cap"] as boolean,
    extracted_values: {
      days: numberOrNull(ev["days"], i, "days"),
      multiple: numberOrNull(ev["multiple"], i, "multiple"),
      amount_cents: numberOrNull(ev["amount_cents"], i, "amount_cents"),
      percent: numberOrNull(ev["percent"], i, "percent"),
    },
    confidence: confidence as Decision["confidence"],
  };
}

export function parseProseItem(raw: unknown, req: ProseRequest, i: number): Prose {
  if (!isPlainObject(raw)) return fail(i, "not an object");
  checkKeys(raw, PROSE_KEYS, i);
  for (const k of ["headline", "plain_english", "why_it_matters", "worst_case_note"] as const) {
    if (typeof raw[k] !== "string") fail(i, `${k} must be a string`);
  }
  return {
    index: req.index,
    // Over-long headlines are trimmed at a word boundary rather than failing the batch.
    headline: clampHeadline(raw["headline"] as string),
    plain_english: raw["plain_english"] as string,
    why_it_matters: raw["why_it_matters"] as string,
    worst_case_note: raw["worst_case_note"] as string,
  };
}

export const HEADLINE_MAX = 60;

/** Trim to HEADLINE_MAX at a word boundary, with an ellipsis when cut. */
export function clampHeadline(h: string): string {
  const t = h.trim();
  if (t.length <= HEADLINE_MAX) return t;
  const cut = t.lastIndexOf(" ", HEADLINE_MAX - 1);
  return (cut > 20 ? t.slice(0, cut) : t.slice(0, HEADLINE_MAX - 1)).replace(/[,;:\-–—]+$/, "") + "…";
}

/**
 * Parse one batch response, aligned to the batch. Items carrying an `index`
 * are matched by it; items without one are matched by position. A request
 * with no answer yields `null` in its slot (a per-item miss, not a batch
 * failure). Throws MalformedResponse when the response is not an array,
 * any item is malformed, or more than half the batch is missing.
 */
function parseBatch<Req extends { index: number }, Out>(
  text: string,
  batch: readonly Req[],
  parseOne: (raw: unknown, req: Req, pos: number) => Out,
): (Out | null)[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripFences(text));
  } catch (e) {
    throw new MalformedResponse(`not JSON: ${(e as Error).message}`);
  }
  if (!Array.isArray(parsed)) throw new MalformedResponse("response is not an array");
  if (parsed.length > batch.length) throw new MalformedResponse(`expected ${batch.length} items, got ${parsed.length}`);

  const byIndex = new Map<number, Req>(batch.map((r) => [r.index, r]));
  const slot = new Map<number, Out>();
  parsed.forEach((item: unknown, pos: number) => {
    const idx = isPlainObject(item) && typeof item["index"] === "number" ? item["index"] : batch[pos]!.index;
    const req = byIndex.get(idx);
    if (req === undefined) fail(pos, `index ${idx} is not in this batch`);
    if (slot.has(idx)) fail(pos, `index ${idx} answered twice`);
    slot.set(idx, parseOne(item, req!, pos));
  });
  const out = batch.map((r) => slot.get(r.index) ?? null);
  const missing = out.filter((x) => x === null).length;
  if (missing * 2 > batch.length) throw new MalformedResponse(`${missing} of ${batch.length} items missing`);
  return out;
}

export const parseDecisionBatch = (text: string, batch: readonly ClassificationRequest[]): (Decision | null)[] =>
  parseBatch(text, batch, parseDecisionItem);

export const parseProseBatch = (text: string, batch: readonly ProseRequest[]): (Prose | null)[] =>
  parseBatch(text, batch, parseProseItem);
