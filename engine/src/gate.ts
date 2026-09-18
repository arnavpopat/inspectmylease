/**
 * gate.ts — the single point where an AnalysisResult is shaped for a
 * viewer before it leaves the server.
 *
 * Three outcomes, decided here and nowhere else:
 *
 *   paid          the full result
 *   clean lease   the full result, free, with nothing sold on the screen
 *   otherwise     the measurement only: the score, the band, the verdict
 *                 line, and how many findings there are at each severity.
 *                 No finding itself crosses the line — not its headline,
 *                 not its category, not a generic sentence about its kind.
 *
 * The line is drawn at the count. A reader learns how much is wrong and how
 * badly, which is what tells them whether to care. Which clauses, and what
 * they say, is the product.
 *
 * A clean lease is free in full because a count of nothing is not a
 * product, and because charging to be told there is nothing wrong is a bad
 * trade for the reader.
 */

import { RULES } from "./rules";
import type { AnalysisResult, Flag, ScoreResult, Tier } from "./types";

export type ViewerTier = "anon" | "paid";

// ---------------------------------------------------------------------------
// Thresholds. Defined here, used everywhere; never inlined at a call site.
// ---------------------------------------------------------------------------

/**
 * A missing clause at or above this many risk points is a real absence, and
 * a lease carrying one is not clean. The checklist runs 3 to 12, so this
 * sits at the midpoint: a missing notice address does not spoil a clean
 * verdict, a missing deposit deadline does.
 */
export const MISSING_CLEAN_THRESHOLD = 6;

/**
 * Below this extraction confidence, a result with no findings means the
 * document was not read properly, not that the lease is fine.
 */
export const CLEAN_MIN_CONFIDENCE = 0.95;

/** Tiers whose presence alone rules out a clean verdict. */
const SERIOUS_TIERS: readonly Tier[] = [1, 2];

// ---------------------------------------------------------------------------
// The anonymous shape
// ---------------------------------------------------------------------------

/**
 * How loudly a finding is presented.
 *
 * Computed here so the free count and the paid report can never sort the
 * same finding into different buckets. The front end applies the identical
 * mapping to a full result; this is the one place it is written down for a
 * gated one.
 */
export type FlagLevel = "nuclear" | "serious" | "worth-fixing" | "minor";

export function flagLevel(f: Flag): FlagLevel {
  if (f.nuclear) return "nuclear";
  if (f.scoring.band === "lawyer" || f.scoring.band === "significant") return "serious";
  if (f.scoring.band === "negotiate") return "worth-fixing";
  return "minor";
}

/**
 * How many findings sit at each severity.
 *
 * This is the whole of what an anonymous viewer learns about the findings:
 * how many, and how bad. It is the colours on the screen and nothing more.
 */
export type LevelCounts = Record<FlagLevel, number>;

/** The score, reduced to what the meter and the counts need. */
export interface AnonScore {
  overall: number;
  band: ScoreResult["band"];
  flag_counts: ScoreResult["flag_counts"];
}

export interface AnonSummary {
  verdict_line: string;
  /** Kept: a caveat about how well the document was read is not a paid insight. */
  reliability_warning: string | null;
  lease_kind_warning: string | null;
}

export interface AnonResult {
  schema_version: AnalysisResult["schema_version"];
  analysis_id: string;
  created_at: string;
  input: AnalysisResult["input"];
  document: AnalysisResult["document"];
  score: AnonScore;
  /**
   * How many findings there are at each severity. The colours on the
   * screen, and the only thing said about the findings themselves.
   */
  level_counts: LevelCounts;
  /**
   * How many findings there are in total, counting each kind of problem
   * once however often the lease repeats it — the same way the report
   * counts them, so the number the reader pays for is the number they were
   * shown.
   */
  finding_count: number;
  /** How many kinds of clause were checked, so the reader can read the count against something. */
  checks_run: number;
  summary: AnonSummary;
  disclaimer: string;
  /** Marks the shape, so a client never has to guess which it received. */
  gated: true;
}

export type GatedResult = AnalysisResult | AnonResult;

const TEASER_BY_RULE: ReadonlyMap<string, string> = new Map(RULES.map((r) => [r.rule_id, r.teaser]));

/** The rule's authored sentence. Never derived from the flag's prose. */
export function teaserFor(ruleId: string): string {
  return TEASER_BY_RULE.get(ruleId) ?? "This clause is worth reading closely before you sign.";
}

// ---------------------------------------------------------------------------
// Clean, and the case that must never be mistaken for clean
// ---------------------------------------------------------------------------

/**
 * A lease is clean when it carries nothing serious, nothing nuclear, no
 * consequential absence, and was read reliably.
 *
 * The absence condition is load-bearing. A lease with no hostile clauses
 * but none of the protective ones is not a clean lease, and saying it is
 * repeats the same failure as clearing a document we could not read.
 */
export function isCleanResult(r: AnalysisResult): boolean {
  if (r.flags.some((f) => f.nuclear)) return false;
  if (r.flags.some((f) => SERIOUS_TIERS.includes(f.tier))) return false;
  if (r.missing.some((m) => m.risk_points >= MISSING_CLEAN_THRESHOLD)) return false;
  if (r.document.extraction_confidence < CLEAN_MIN_CONFIDENCE) return false;
  return true;
}

/**
 * A result with no findings that came from a document we could not read
 * properly. It must render as an extraction problem, never as a clean
 * verdict and never as a paywall: an empty preview of an unread lease is
 * the worst of both.
 */
export function isUnreliableEmptyResult(r: AnalysisResult): boolean {
  return r.flags.length === 0 && r.document.extraction_confidence < CLEAN_MIN_CONFIDENCE;
}

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

/**
 * One representative flag per rule, strongest first.
 *
 * A lease repeats the same clause across its addenda — a holdover penalty
 * can appear six times — and the score already counts each rule once. The
 * preview and the counts follow the same rule, so the free screen and the
 * paid report agree on how many problems the lease has.
 */
export function distinctByRule(flags: readonly Flag[]): Flag[] {
  const seen = new Set<string>();
  const out: Flag[] = [];
  for (const f of flags) {
    if (seen.has(f.rule_id)) continue;
    seen.add(f.rule_id);
    out.push(f);
  }
  return out;
}

/** How many kinds of clause the pattern pass looks for. */
export const CHECKS_RUN = RULES.length;

/** Tallies findings by severity, counting each kind of problem once. */
export function countByLevel(flags: readonly Flag[]): LevelCounts {
  const counts: LevelCounts = { nuclear: 0, serious: 0, "worth-fixing": 0, minor: 0 };
  for (const f of distinctByRule(flags)) counts[flagLevel(f)] += 1;
  return counts;
}

export function gateResult(r: AnalysisResult, tier: ViewerTier): GatedResult {
  if (tier === "paid") return r;
  // A clean lease is free in full: nothing is sold on that screen.
  if (isCleanResult(r)) return r;

  const distinct = distinctByRule(r.flags);
  return {
    schema_version: r.schema_version,
    analysis_id: r.analysis_id,
    created_at: r.created_at,
    input: r.input,
    document: r.document,
    score: { overall: r.score.overall, band: r.score.band, flag_counts: r.score.flag_counts },
    level_counts: countByLevel(r.flags),
    finding_count: distinct.length,
    checks_run: CHECKS_RUN,
    summary: {
      verdict_line: r.summary.verdict_line,
      reliability_warning: r.summary.reliability_warning,
      lease_kind_warning: r.summary.lease_kind_warning,
    },
    disclaimer: r.disclaimer,
    gated: true,
  };
}

/**
 * Whether there is anything to sell for this result.
 *
 * A clean lease is free in full, so there is nothing to buy. A document we
 * could not read has nothing to sell either, and charging for it would be
 * selling a guess. Any checkout session must be refused for both.
 */
export function isPurchasable(r: AnalysisResult): boolean {
  return !isCleanResult(r) && !isUnreliableEmptyResult(r);
}

/** True when the value is the reduced shape rather than a full result. */
export const isGated = (r: GatedResult): r is AnonResult => (r as AnonResult).gated === true;
