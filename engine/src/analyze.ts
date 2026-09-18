/**
 * analyze.ts — SCHEMA.md §8 steps 2, 5 and 6, plus the async wrapper that
 * runs step 4 between them.
 *
 *   text ─▶ pattern pass ─▶ context gates ─▶ [LLM classification]
 *        ─▶ exposure + scoring + prose + redline + detection ─▶ ids ─▶ sort
 *        ─▶ ScoreResult
 *
 * `analyzeText` is synchronous and pattern-only (no model): template prose,
 * `detection.method: "pattern"`, `llm_confidence: null`. It is what the
 * golden files lock. `analyzeDocument` runs the classifier and feeds its
 * outcomes through the same builder.
 *
 * Missing-clause detection (step 3) is a separate stage; its results are
 * passed in. Pure and deterministic for a given set of classification
 * outcomes. `LeaseContext.state` is read only to fill the `{state}`
 * placeholder in redline copy, never for scoring (§0.6).
 */

import { candidateKey, classifyCandidates, writeProse, type ClassificationCache, type ClassificationOutcome, type Classifier, type Prose } from "./classify";
import { computeExposure, type ExtractedValues } from "./exposure";
import { runPatternPass, type Candidate } from "./pattern-pass";
import { PROSE_TEMPLATES } from "./prose/templates";
import { RULES, type RuleDefinition, type RuleId } from "./rules";
import { computeScoring, effectiveLikelihood, rollup, severityFor } from "./scoring";
import { flagId } from "./sha256";
import type { Asymmetry, DocumentMeta, Flag, LeaseContext, LlmConfidence, MissingClause, Redline, ScoreResult } from "./types";

export { candidateKey } from "./classify";

export interface AnalyzeInput {
  text: string;
  context: LeaseContext;
  document: Pick<DocumentMeta, "master_lease_attached">;
  /** From the missing-clause stage; defaults to none. */
  missing?: readonly MissingClause[];
  /**
   * Outcomes from the classification stage keyed by `candidateKey`. When
   * the map is absent the run is pattern-only. A candidate absent from a
   * present map is treated as a fallback ("not_classified").
   */
  classifications?: ReadonlyMap<string, ClassificationOutcome>;
  /**
   * Model prose keyed by `candidateKey`, from the prose pass. Absent, or
   * missing an entry, means that flag reads in the rule's own words.
   */
  prose?: ReadonlyMap<string, Prose>;
}

export interface AnalyzeOutput {
  candidates: Candidate[];
  flags: Flag[];
  score: ScoreResult;
}

const RULE_BY_ID: ReadonlyMap<RuleId, RuleDefinition> = new Map(RULES.map((r) => [r.rule_id, r]));

export function ruleFor(id: RuleId): RuleDefinition {
  const r = RULE_BY_ID.get(id);
  if (r === undefined) throw new Error(`unknown rule ${id}`);
  return r;
}

const overlaps = (a: Candidate, b: Candidate): boolean => a.span.start < b.span.end && b.span.start < a.span.end;

// ---------------------------------------------------------------------------
// Context gates (conjuncts the pattern pass could not evaluate)
// ---------------------------------------------------------------------------

/**
 * Applied before classification so the model never sees a candidate the
 * context already rules out. The TERM_LIQUIDATED pair collapses to the
 * standard twin here; `resolveLiquidated` may promote it afterwards.
 */
export function applyContextGates(
  candidates: readonly Candidate[],
  context: LeaseContext,
  document: Pick<DocumentMeta, "master_lease_attached">,
): Candidate[] {
  const isSublease = context.lease_type === "sublease";
  return candidates.filter((c) => {
    const rule = ruleFor(c.rule_id);
    if (!rule.active) return false;
    if (rule.sublease_only && !isSublease) return false;
    if ((c.rule_id === "SUB_MASTER_NOT_ATTACHED" || c.rule_id === "SUB_MASTER_LEASE_INDEMNITY") && document.master_lease_attached) return false;
    if (c.rule_id === "LIAB_JOINT_SEVERAL" && context.tenant_count !== null && context.tenant_count <= 1) return false;
    if (c.rule_id === "TERM_LIQUIDATED_EXCESSIVE") {
      const twin = candidates.some((o) => o.rule_id === "TERM_LIQUIDATED_STANDARD" && overlaps(o, c));
      if (twin) return false;
    }
    return true;
  });
}

/** Fee multiple from extracted values, or null when nothing usable was extracted. */
function feeMultiple(ex: ExtractedValues | null, rent: number | null): number | null {
  if (ex === null) return null;
  if (ex.multiple !== null) return ex.multiple;
  if (ex.amount_cents !== null && rent !== null && rent > 0) return ex.amount_cents / rent;
  return null;
}

/** After classification: a standard buyout whose extracted fee exceeds 2× rent becomes the excessive (nuclear) rule. */
export function resolveLiquidated(
  candidates: readonly Candidate[],
  context: LeaseContext,
  extractedFor: (c: Candidate) => ExtractedValues | null,
): Candidate[] {
  return candidates.map((c) => {
    if (c.rule_id !== "TERM_LIQUIDATED_STANDARD") return c;
    const m = feeMultiple(extractedFor(c), context.monthly_rent_cents);
    return m !== null && m > 2 ? { ...c, rule_id: "TERM_LIQUIDATED_EXCESSIVE" } : c;
  });
}

// ---------------------------------------------------------------------------
// Redline interpolation
// ---------------------------------------------------------------------------

export function formatCents(cents: number): string {
  const dollars = Math.round(cents / 100);
  return "$" + dollars.toLocaleString("en-US");
}

export function interpolate(template: string, context: LeaseContext): string {
  return template
    .replace(/\{rent\}/g, context.monthly_rent_cents !== null ? formatCents(context.monthly_rent_cents) : "one month's rent")
    .replace(/\{deposit\}/g, context.deposit_cents !== null ? formatCents(context.deposit_cents) : "your deposit")
    .replace(/\{state\}/g, context.state ?? "your state");
}

export function buildRedline(rule: RuleDefinition, context: LeaseContext): Redline {
  const r = rule.redline;
  return {
    action: r.action,
    ask: interpolate(r.ask, context),
    suggested_language: r.suggested_language !== null ? interpolate(r.suggested_language, context) : null,
    fallback: r.fallback !== null ? interpolate(r.fallback, context) : null,
    post_signing_note: context.already_signed === true && r.post_signing_note !== null ? interpolate(r.post_signing_note, context) : null,
  };
}

// ---------------------------------------------------------------------------
// Flag builder
// ---------------------------------------------------------------------------

export interface BuildFlagOptions {
  /** Outcome for this candidate, or null in pattern-only mode. */
  outcome: ClassificationOutcome | null;
  /** True when the classification stage ran at all (sets detection.method). */
  llmMode: boolean;
  /**
   * Model prose for this candidate, when the prose pass has run and paid
   * for it. Absent means the templates stand in — which is the normal state
   * of a report nobody has unlocked yet, not a failure.
   */
  prose?: Prose | null;
}

export function buildFlag(c: Candidate, context: LeaseContext, opts: BuildFlagOptions = { outcome: null, llmMode: false }): Flag {
  const rule = ruleFor(c.rule_id);
  const classified = opts.outcome?.kind === "classified" ? opts.outcome.classification : null;
  const extracted: ExtractedValues | null = classified !== null
    ? { multiple: classified.extracted_values.multiple, amount_cents: classified.extracted_values.amount_cents }
    : null;

  const exposure = computeExposure(rule, context, c.excerpt, extracted);
  if (classified !== null && classified.has_cap && exposure.is_uncapped) exposure.is_uncapped = false;
  // The worst-case note is written by the prose pass, so before anyone has
  // unlocked the report this is the rule's own phrasing. It sets a sentence,
  // never a figure, so no number moves when it changes.
  if (opts.prose != null && opts.prose.worst_case_note.trim().length > 0) exposure.worst_case_note = opts.prose.worst_case_note.trim();

  const llmConfidence: LlmConfidence | null =
    classified !== null ? classified.confidence : opts.outcome !== null ? "low" : null;
  const asymmetry: Asymmetry = classified !== null && classified.one_way && !classified.has_cap ? 1.5 : rule.asymmetry;

  const scoring = computeScoring({
    severity: severityFor(exposure, rule.sev_override),
    likelihood: effectiveLikelihood(rule.likelihood, llmConfidence),
    asymmetry,
  });

  const prose = opts.prose ?? PROSE_TEMPLATES[c.rule_id];

  return {
    id: flagId(c.rule_id, c.excerpt),
    rule_id: c.rule_id,
    category: rule.category,
    tier: rule.tier,
    nuclear: rule.nuclear,
    excerpt: c.excerpt,
    span: c.span,
    headline: prose.headline,
    plain_english: prose.plain_english,
    why_it_matters: prose.why_it_matters,
    exposure,
    scoring,
    deviation: rule.deviation,
    redline: buildRedline(rule, context),
    detection: {
      method: opts.llmMode ? "pattern_llm" : "pattern",
      pattern_ids: c.pattern_ids,
      llm_classification: classified?.classification ?? null,
      llm_confidence: llmConfidence,
    },
  };
}

/** Pattern-only scoring of one candidate. */
export const scoreCandidate = (c: Candidate, context: LeaseContext): Flag => buildFlag(c, context);

/** §1: flags sorted by scoring.normalized DESC, then tier ASC; span and rule_id break remaining ties. */
export function sortFlags<T extends Pick<Flag, "scoring" | "tier" | "span" | "rule_id">>(flags: T[]): T[] {
  return [...flags].sort(
    (a, b) =>
      b.scoring.normalized - a.scoring.normalized ||
      a.tier - b.tier ||
      a.span.start - b.span.start ||
      (a.rule_id < b.rule_id ? -1 : a.rule_id > b.rule_id ? 1 : 0),
  );
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

/** Steps 5–6 for already-detected candidates. Exported for the pipeline; prefer `analyzeText` / `analyzeDocument`. */
export function assemble(candidates: Candidate[], input: AnalyzeInput): AnalyzeOutput {
  const outcomes = input.classifications;
  const llmMode = outcomes !== undefined;
  const outcomeFor = (c: Candidate): ClassificationOutcome | null =>
    llmMode ? (outcomes.get(candidateKey(c)) ?? { kind: "fallback", reason: "not_classified", detail: null }) : null;

  // Pair each candidate with its outcome BEFORE any relabeling, since the
  // outcome map is keyed by the rule the model was asked about.
  // Prose is looked up here, with the outcome, and carried alongside it:
  // `resolveLiquidated` can relabel a candidate, which changes its key, and
  // both maps were keyed by the rule the model was actually asked about.
  let pairs = applyContextGates(candidates, input.context, input.document).map((c) => ({ c, outcome: outcomeFor(c), prose: input.prose?.get(candidateKey(c)) ?? null }));
  if (llmMode) {
    pairs = pairs.filter(({ outcome }) => !(outcome?.kind === "classified" && !outcome.classification.confirmed));
    const extractedOf = new Map(pairs.map(({ c, outcome }) => [c, outcome?.kind === "classified"
      ? { multiple: outcome.classification.extracted_values.multiple, amount_cents: outcome.classification.extracted_values.amount_cents }
      : null]));
    const relabeled = resolveLiquidated(pairs.map((p) => p.c), input.context, (c) => extractedOf.get(c) ?? null);
    pairs = pairs.map((p, i) => ({ c: relabeled[i]!, outcome: p.outcome, prose: p.prose }));
  }

  const flags = sortFlags(pairs.map(({ c, outcome, prose }) => buildFlag(c, input.context, { outcome, llmMode, prose })));
  const score = rollup(flags, input.missing ?? []);
  return { candidates, flags, score };
}

/** Synchronous, pattern-only. What the golden files lock. */
export function analyzeText(input: AnalyzeInput): AnalyzeOutput {
  const candidates = runPatternPass(input.text);
  return assemble(candidates, input);
}

/**
 * Full pipeline: pattern pass, context gates, the decision pass, assembly.
 *
 * The decision pass only. This is what runs when a lease is uploaded, for
 * everyone, paid or not — it settles the flag list, the score and the band,
 * which is everything the free view shows. Every flag reads in the rule's
 * own words until `writeReportProse` has run, and a reader who never pays
 * never costs us a sentence of generated prose.
 */
export async function analyzeDocument(
  input: Omit<AnalyzeInput, "classifications" | "prose"> & { classifier: Classifier; cache?: ClassificationCache; cacheNamespace?: string },
): Promise<AnalyzeOutput & { classifications: ReadonlyMap<string, ClassificationOutcome> }> {
  const candidates = runPatternPass(input.text);
  const gated = applyContextGates(candidates, input.context, input.document);
  const classifications = await classifyCandidates(gated, input.text, input.classifier, {
    ...(input.cache !== undefined ? { cache: input.cache } : {}),
    ...(input.cacheNamespace !== undefined ? { cacheNamespace: input.cacheNamespace } : {}),
  });
  return { ...assemble(candidates, { ...input, classifications }), classifications };
}

/**
 * The prose pass, at the unlock moment.
 *
 * Re-assembles the same analysis with model prose in place of the templates.
 * The decisions are passed back in rather than recomputed, so the score, the
 * band and the flag list are the ones the reader was already shown — paying
 * buys words, and must never move a number.
 */
export async function writeReportProse(
  input: Omit<AnalyzeInput, "prose"> & {
    classifications: ReadonlyMap<string, ClassificationOutcome>;
    classifier: Classifier;
    cache?: ClassificationCache<Prose>;
    cacheNamespace?: string;
  },
): Promise<AnalyzeOutput> {
  const candidates = runPatternPass(input.text);
  const gated = applyContextGates(candidates, input.context, input.document);
  const prose = await writeProse(gated, input.text, input.classifications, input.classifier, {
    ...(input.cache !== undefined ? { cache: input.cache } : {}),
    ...(input.cacheNamespace !== undefined ? { cacheNamespace: input.cacheNamespace } : {}),
  });
  return assemble(candidates, { ...input, prose });
}
