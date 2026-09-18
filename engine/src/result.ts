/**
 * result.ts — SCHEMA.md §8 step 7: assemble the `AnalysisResult`.
 *
 * Everything here is templated in code. The summary strings follow the §9
 * copy rule and are checked by the leak guard in tests.
 */

import { uuidv7, type IdSource } from "./ids";
import type { Prose } from "./classify/types";
import type { AnalysisResult, DocumentMeta, Flag, LeaseContext, MissingClause, ScoreResult, Summary } from "./types";
import { DISCLAIMER, SCHEMA_VERSION } from "./types";

/** §3.5 and SCHEMA.md §2: OCR below this confidence gets a reliability warning. */
export const OCR_WARNING_CONFIDENCE = 0.85;
/** Asks folded into the negotiation email. */
export const EMAIL_MAX_ASKS = 5;

export function verdictLine(score: ScoreResult, context: LeaseContext): string {
  const signed = context.already_signed === true;
  switch (score.band) {
    case "standard":
      return signed
        ? "This lease is close to ordinary practice; keep good records and you should be fine."
        : "This lease is close to ordinary practice; nothing here needs more than a careful read.";
    case "negotiate":
      return signed
        ? "This lease has terms that favor the landlord; document everything from day one."
        : "This lease has terms worth pushing back on before you sign.";
    case "significant":
      return signed
        ? "This lease shifts real risk onto you; start documenting now and read the flagged terms closely."
        : "This lease shifts real risk onto you; negotiate the flagged terms before you sign.";
    case "lawyer":
      if (score.flag_counts.nuclear > 0) {
        return signed
          ? "This lease contains a clause severe enough that you should have it reviewed now."
          : "This lease contains a clause severe enough to get reviewed before you sign.";
      }
      return signed
        ? "This lease stacks enough risk that you should have it reviewed now."
        : "This lease stacks enough risk that you should have it reviewed before you sign.";
  }
}

/** The flag with the largest dollar exposure, else the first uncapped flag, else null. */
export function biggestDollarRisk(flags: readonly Flag[]): string | null {
  let best: Flag | null = null;
  for (const f of flags) {
    const amt = f.exposure.amount_cents;
    if (amt !== null && (best === null || amt > (best.exposure.amount_cents ?? -1))) best = f;
  }
  if (best !== null) return best.id;
  const uncapped = flags.find((f) => f.exposure.is_uncapped);
  return uncapped?.id ?? null;
}

export function reliabilityWarning(document: DocumentMeta): string | null {
  const notes: string[] = [];
  if (document.extraction_method === "ocr" && document.extraction_confidence < OCR_WARNING_CONFIDENCE) {
    notes.push("This document was scanned and some text may be garbled; check any quoted clause against the original.");
  } else if (document.extraction_method === "native_pdf" && document.extraction_confidence < OCR_WARNING_CONFIDENCE) {
    notes.push("Some pages of this PDF had no readable text and were not analyzed.");
  }
  if (document.truncated) {
    notes.push("The document was longer than we can process; only the first part was analyzed.");
  }
  return notes.length > 0 ? notes.join(" ") : null;
}

export function negotiationEmail(flags: readonly Flag[], context: LeaseContext): string {
  const asks: string[] = [];
  for (const f of flags) {
    const ask = f.redline.ask.trim();
    if (ask.length > 0 && !asks.includes(ask)) asks.push(ask);
    if (asks.length >= EMAIL_MAX_ASKS) break;
  }
  const signed = context.already_signed === true;
  if (asks.length === 0) {
    return signed
      ? "Hi — I've reviewed the lease and don't have any changes to request. Thanks."
      : "Hi — I've reviewed the lease and I'm comfortable with the terms as written. Thanks.";
  }
  const intro = signed
    ? "Hi — now that I've had a chance to read the lease closely, I'd like to ask about a few terms:"
    : "Hi — before signing, I'd like to discuss a few terms in the lease:";
  const body = asks.map((a, i) => `${i + 1}. ${a}`).join("\n");
  return `${intro}\n\n${body}\n\nHappy to talk through any of these. Thanks.`;
}

export function buildSummary(flags: readonly Flag[], score: ScoreResult, document: DocumentMeta, context: LeaseContext, leaseKindWarning: string | null = null): Summary {
  return {
    verdict_line: verdictLine(score, context),
    top_three: flags.slice(0, 3).map((f) => f.id),
    biggest_dollar_risk: biggestDollarRisk(flags),
    reliability_warning: reliabilityWarning(document),
    lease_kind_warning: leaseKindWarning,
    negotiation_email: negotiationEmail(flags, context),
  };
}

export interface AssembleResultInput {
  context: LeaseContext;
  document: DocumentMeta;
  flags: Flag[];
  missing: MissingClause[];
  score: ScoreResult;
  /** From `leaseKindWarning(detectLeaseKind(text))`; null for a home rental. */
  lease_kind_warning?: string | null;
  /** Injectable for tests; production uses the real clock and CSPRNG. */
  ids?: IdSource;
}

export function assembleResult(input: AssembleResultInput): AnalysisResult {
  const now = input.ids?.now?.() ?? Date.now();
  return {
    schema_version: SCHEMA_VERSION,
    analysis_id: uuidv7(input.ids ?? {}),
    created_at: new Date(now).toISOString(),
    input: input.context,
    document: input.document,
    score: input.score,
    flags: input.flags,
    missing: input.missing,
    summary: buildSummary(input.flags, input.score, input.document, input.context, input.lease_kind_warning ?? null),
    disclaimer: DISCLAIMER,
  };
}

/**
 * Overlay model prose onto a stored report, at the unlock moment.
 *
 * Only wording changes. The score, the band, the flag list and every figure
 * are the ones already computed and already shown — paying buys sentences,
 * never a different measurement. A flag with no prose keeps the rule's own
 * words, which is the normal state of a report nobody has unlocked and the
 * fallback when the model fails after payment.
 *
 * Keyed by `rule_id:span.start`, the same key the classification stage uses.
 */
export function applyProse(result: AnalysisResult, prose: ReadonlyMap<string, Prose>): AnalysisResult {
  if (prose.size === 0) return result;
  let changed = false;
  const flags = result.flags.map((f) => {
    const p = prose.get(`${f.rule_id}:${f.span.start}`);
    if (p === undefined) return f;
    changed = true;
    return {
      ...f,
      headline: p.headline,
      plain_english: p.plain_english,
      why_it_matters: p.why_it_matters,
      ...(p.worst_case_note.trim().length > 0 ? { exposure: { ...f.exposure, worst_case_note: p.worst_case_note.trim() } } : {}),
    };
  });
  return changed ? { ...result, flags } : result;
}
