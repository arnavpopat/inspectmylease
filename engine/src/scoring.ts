/**
 * scoring.ts — SCHEMA.md §5, as pure functions.
 *
 * Nothing here does I/O, reads a clock, or consults `LeaseContext.state`.
 * Same inputs ⇒ byte-identical outputs (§0.2). Every figure is computed in
 * code; the model never supplies a number (§0.1).
 *
 * There is deliberately no enforceability term (§5.4).
 */

import type {
  Asymmetry,
  Band,
  Category,
  DeviationStatus,
  Exposure,
  Flag,
  LlmConfidence,
  MissingClause,
  ScoreResult,
  Scoring,
  Severity,
  Tier,
} from "./types";

// ---------------------------------------------------------------------------
// Constants from the spec
// ---------------------------------------------------------------------------

/** All categories, in SCHEMA.md §3 order. `category_scores` carries every one. */
export const CATEGORIES: readonly Category[] = [
  "deposit",
  "termination",
  "renewal",
  "fees",
  "rent",
  "maintenance",
  "liability",
  "indemnity",
  "dispute",
  "rights_waiver",
  "entry",
  "use",
  "sublease_specific",
];

/** §5.5 */
export const TIER_WEIGHT: Readonly<Record<Tier, number>> = { 1: 1.0, 2: 0.8, 3: 0.7, 4: 0.5 };

/** §5.4 — theoretical max raw: (5/5) * 1.0 * 1.5. */
export const MAX_RAW = 1.5;

/** §5.5 */
export const MISSING_CAP = 15;
export const MISSING_WEIGHT = 0.6;
export const NUCLEAR_FLOOR = 76;

/** §3.5 — `llm_confidence: "low"` multiplies likelihood by this. */
export const LOW_CONFIDENCE_LIKELIHOOD_FACTOR = 0.8;

/**
 * §5.5 (1.2.0) — how much a rule's deviation status scales its contribution
 * to the rollup. A clause most leases contain should not move the meter
 * the way a rare one does.
 */
export const DEVIATION_WEIGHT: Readonly<Record<DeviationStatus, number>> = {
  standard: 0.5,
  uncommon: 0.75,
  aggressive: 1.0,
  rare: 1.0,
};

/** §5.5 (1.2.0) — each successive rule, worst first, counts this much of the one before it. */
export const DECAY = 0.5;

// ---------------------------------------------------------------------------
// §5.1 Severity
// ---------------------------------------------------------------------------

/**
 * Severity from a multiple of monthly rent.
 *
 *   < 0.5 → 1 | [0.5, 1.5) → 2 | [1.5, 4) → 3 | [4, 9] → 4 | > 9 → 5
 */
export function severityFromMultiple(multiple: number): Severity {
  if (Number.isNaN(multiple)) throw new RangeError("multiple_of_rent must be a number");
  if (multiple < 0.5) return 1;
  if (multiple < 1.5) return 2;
  if (multiple < 4) return 3;
  if (multiple <= 9) return 4;
  return 5;
}

/**
 * Severity for a flag. Uncapped exposure forces 5 (§3.1). A monetary
 * exposure maps through the table. A non-monetary exposure uses the rule's
 * `sev_override`; a rule with neither is a pipeline bug and throws.
 */
export function severityFor(
  exposure: Pick<Exposure, "multiple_of_rent" | "is_uncapped">,
  sevOverride: Severity | null,
): Severity {
  if (exposure.is_uncapped) return 5;
  if (exposure.multiple_of_rent !== null) return severityFromMultiple(exposure.multiple_of_rent);
  if (sevOverride !== null) return sevOverride;
  throw new Error("severityFor: non-monetary exposure with no sev_override");
}

// ---------------------------------------------------------------------------
// §5.2 / §3.5 Likelihood
// ---------------------------------------------------------------------------

/** Rule-table likelihood, discounted for low model confidence. Two-decimal precision. */
export function effectiveLikelihood(base: number, llmConfidence: LlmConfidence | null): number {
  const v = llmConfidence === "low" ? base * LOW_CONFIDENCE_LIKELIHOOD_FACTOR : base;
  return Math.round(v * 100) / 100;
}

// ---------------------------------------------------------------------------
// §5.4 Normalization and bands
// ---------------------------------------------------------------------------

/** 0–30 standard · 31–55 negotiate · 56–75 significant · 76–100 lawyer */
export function bandFor(score: number): Band {
  if (score <= 30) return "standard";
  if (score <= 55) return "negotiate";
  if (score <= 75) return "significant";
  return "lawyer";
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export interface ScoringInput {
  severity: Severity;
  likelihood: number;
  asymmetry: Asymmetry;
}

/**
 * raw        = (severity / 5) * likelihood * asymmetry
 * normalized = round(100 * raw / 1.5), clamped to [0, 100]
 */
export function computeScoring(input: ScoringInput): Scoring {
  const rawExact = (input.severity / 5) * input.likelihood * input.asymmetry;
  const normalized = clamp(Math.round((100 * rawExact) / MAX_RAW), 0, 100);
  return {
    severity: input.severity,
    likelihood: input.likelihood,
    asymmetry: input.asymmetry,
    raw: Math.round(rawExact * 10_000) / 10_000,
    normalized,
    band: bandFor(normalized),
  };
}

// ---------------------------------------------------------------------------
// §5.5 Rollup
// ---------------------------------------------------------------------------

/** The slice of a Flag the rollup reads. A full `Flag` satisfies it. */
export type RollupFlag = Pick<Flag, "rule_id" | "tier" | "nuclear" | "category"> & {
  span: Pick<Flag["span"], "start" | "end">;
  scoring: Pick<Scoring, "normalized">;
  exposure: Pick<Exposure, "amount_cents">;
  deviation: { status: DeviationStatus };
};

/** The slice of a MissingClause the rollup reads. */
export type RollupMissing = Pick<MissingClause, "category" | "risk_points">;

/**
 * Worst-clause-first combine over non-nuclear flags, unrounded (§5.5, 1.2.0):
 *
 *   contribution_r = (normalized_r / 100) * tier_weight[tier_r] * deviation_weight[status_r]
 *   aggregate      = 100 * min(1, Σ_i c_i * DECAY^i)   over rules sorted by c desc
 *
 * Each rule contributes once per lease, at its largest contribution across
 * every clause it fired on. The worst rule counts fully; each next one
 * counts half as much as the one before, so the score is about the worst
 * thing in the lease and boilerplate cannot pile up to a red meter.
 *
 * Replaced the saturating product combine, which sent every long
 * management-company lease to 94–99 on eleven small flags.
 *
 * Properties kept: monotonic (adding a flag never lowers the score),
 * bounded at 100, order-independent (rules are sorted before summing).
 */
export function combine(flags: readonly RollupFlag[]): number {
  const bestByRule = new Map<string, number>();
  for (const f of flags) {
    if (f.nuclear) continue;
    const contribution =
      (clamp(f.scoring.normalized, 0, 100) / 100) * TIER_WEIGHT[f.tier] * DEVIATION_WEIGHT[f.deviation.status];
    const prev = bestByRule.get(f.rule_id);
    if (prev === undefined || contribution > prev) bestByRule.set(f.rule_id, contribution);
  }
  const contributions = [...bestByRule.values()].sort((a, b) => b - a);
  let sum = 0;
  let weight = 1;
  for (const c of contributions) {
    sum += c * weight;
    weight *= DECAY;
  }
  return 100 * Math.min(1, sum);
}

/** min(15, Σ risk_points * 0.6), unrounded. */
export function missingComponent(missing: readonly RollupMissing[]): number {
  let sum = 0;
  for (const m of missing) sum += m.risk_points;
  return Math.min(MISSING_CAP, sum * MISSING_WEIGHT);
}

/** max(76, max normalized over nuclear flags), or 0 with no nuclear flags. */
export function nuclearFloor(flags: readonly RollupFlag[]): number {
  let floor = 0;
  for (const f of flags) {
    if (!f.nuclear) continue;
    floor = Math.max(floor, NUCLEAR_FLOOR, clamp(f.scoring.normalized, 0, 100));
  }
  return floor;
}

interface Components {
  aggregate: number;
  missing: number;
  floor: number;
  overall: number;
}

/**
 * Integer components. `aggregate` is the combine before the missing
 * component is added, so `min(100, aggregate + missing)` and `floor` are
 * the two values `overall` is the max of.
 */
function scoreSet(flags: readonly RollupFlag[], missing: readonly RollupMissing[]): Components {
  const aggregate = Math.round(combine(flags));
  const miss = Math.round(missingComponent(missing));
  const floor = Math.round(nuclearFloor(flags));
  const withMissing = Math.min(100, aggregate + miss);
  return { aggregate, missing: miss, floor, overall: Math.min(100, Math.max(withMissing, floor)) };
}

/**
 * Sum of worst cases over non-overlapping spans: flags whose spans overlap
 * are one clause carrying several risks, so only the largest amount among
 * them counts. Null when no flag carries a dollar figure.
 */
export function totalExposureCents(flags: readonly RollupFlag[]): number | null {
  const priced = flags
    .filter((f) => f.exposure.amount_cents !== null)
    .sort((a, b) => a.span.start - b.span.start || a.span.end - b.span.end);
  if (priced.length === 0) return null;
  let total = 0;
  let groupEnd = -Infinity;
  let groupMax = 0;
  for (const f of priced) {
    const amount = f.exposure.amount_cents!;
    if (f.span.start < groupEnd) {
      groupEnd = Math.max(groupEnd, f.span.end);
      groupMax = Math.max(groupMax, amount);
    } else {
      total += groupMax;
      groupEnd = f.span.end;
      groupMax = amount;
    }
  }
  return total + groupMax;
}

export function rollup(flags: readonly RollupFlag[], missing: readonly RollupMissing[]): ScoreResult {
  const all = scoreSet(flags, missing);

  const category_scores = {} as Record<Category, number>;
  for (const c of CATEGORIES) {
    category_scores[c] = scoreSet(
      flags.filter((f) => f.category === c),
      missing.filter((m) => m.category === c),
    ).overall;
  }

  const flag_counts = { tier1: 0, tier2: 0, tier3: 0, tier4: 0, nuclear: 0 };
  for (const f of flags) {
    flag_counts[`tier${f.tier}`] += 1;
    if (f.nuclear) flag_counts.nuclear += 1;
  }

  return {
    overall: all.overall,
    band: bandFor(all.overall),
    aggregate_component: all.aggregate,
    nuclear_floor: all.floor,
    missing_component: all.missing,
    category_scores,
    total_exposure_cents: totalExposureCents(flags),
    flag_counts,
  };
}
