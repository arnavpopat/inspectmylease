/**
 * types.ts — the SCHEMA.md contract, verbatim.
 *
 * Every interface here is named exactly as in SCHEMA.md. Section markers
 * (§n) refer to that file. Do not change field names or add numeric fields
 * without bumping `schema_version`.
 *
 * Invariants worth restating at the type level (SCHEMA.md §0):
 *   - The LLM never emits a number. Every numeric field below is computed.
 *   - Scores never depend on `LeaseContext.state`. There is no jurisdiction layer.
 *   - No field anywhere carries a legal conclusion.
 */

// ---------------------------------------------------------------------------
// Constants (§1, §9)
// ---------------------------------------------------------------------------

/**
 * 1.1.0 (2026-09-16): added `summary.lease_kind_warning`; each rule counts once
 * per lease in §5.5; `IND_DEFEND_UNCAPPED` is no longer nuclear.
 * 1.2.0 (2026-09-16): §5.5 rollup is worst-clause-first with deviation
 * weighting; `NUC_CRIME_FREE` demoted and `USE_ARREST_TERMINATION` added.
 */
export const SCHEMA_VERSION = "1.2.0" as const;
export type SchemaVersion = typeof SCHEMA_VERSION;

/** §9 — renders above the results, not only in the footer. */
export const DISCLAIMER =
  "This tool provides general information about lease terms and is not legal advice. " +
  "It does not create an attorney-client relationship and cannot account for every fact " +
  "of your situation. Laws vary by state and city and change over time. For advice about " +
  "your specific lease, consult a licensed attorney or your local tenants' rights organization.";

// ---------------------------------------------------------------------------
// Shared enums / scalars
// ---------------------------------------------------------------------------

/** §3 */
export type Category =
  | "deposit"
  | "termination"          // early exit, buyout, acceleration, holdover
  | "renewal"              // auto-renew, notice windows
  | "fees"                 // late, NSF, admin, RUBS, hidden recurring
  | "rent"                 // escalation, mid-term increase
  | "maintenance"          // repair shifting, response windows
  | "liability"            // joint-and-several, personal guarantees
  | "indemnity"            // hold harmless, duty to defend, insurance
  | "dispute"              // arbitration, jury waiver, venue, fee shifting
  | "rights_waiver"        // habitability, notice/cure, self-help consent
  | "entry"                // landlord access
  | "use"                  // guests, occupancy, pets, alterations, crime-free
  | "sublease_specific";   // master lease exposure, sublessor default risk

/** §3 — flag tier; drives `tier_weight` in the rollup (§5.5). */
export type Tier = 1 | 2 | 3 | 4;

/** §5.1 */
export type Severity = 1 | 2 | 3 | 4 | 5;

/** §5.3 */
export type Asymmetry = 1.0 | 1.25 | 1.5;

/** §5.4 band thresholds: 0–30 standard, 31–55 negotiate, 56–75 significant, 76–100 lawyer. */
export type Band = "standard" | "negotiate" | "significant" | "lawyer";

/** §2 */
export type LeaseType = "direct" | "sublease" | "roommate" | "commercial" | "unknown";

/** §2 */
export type ExtractionMethod = "native_pdf" | "ocr" | "docx" | "pasted_text";

/** §3.1 */
export type ExposureBasis =
  | "deposit"
  | "monthly_rent"
  | "remaining_term"
  | "fixed_fee"
  | "uncapped"
  | "non_monetary";

/** §3.3 */
export type DeviationStatus = "standard" | "uncommon" | "aggressive" | "rare";

/** §3.4 */
export type RedlineAction =
  | "strike"
  | "replace"
  | "add_carveout"
  | "add_cap"
  | "request_disclosure"
  | "negotiate";

/** §3.5 */
export type DetectionMethod = "pattern" | "pattern_llm";

/** §3.5 */
export type LlmConfidence = "high" | "medium" | "low";

// ---------------------------------------------------------------------------
// §1 Top-level object
// ---------------------------------------------------------------------------

export interface AnalysisResult {
  schema_version: SchemaVersion;    // "1.2.0"
  analysis_id: string;              // uuid v7
  created_at: string;               // ISO 8601 UTC
  input: LeaseContext;
  document: DocumentMeta;
  score: ScoreResult;
  flags: Flag[];                    // sorted by scoring.normalized DESC, then tier ASC
  missing: MissingClause[];
  summary: Summary;
  disclaimer: string;               // constant, see §9 / DISCLAIMER
}

// ---------------------------------------------------------------------------
// §2 Input
// ---------------------------------------------------------------------------

export interface LeaseContext {
  state: string | null;             // USPS 2-letter, uppercase. Collected, not used in scoring (§0.6)
  city: string | null;
  lease_type: LeaseType;
  monthly_rent_cents: number | null;
  deposit_cents: number | null;
  term_months: number | null;
  tenant_count: number | null;      // drives joint-and-several weighting
  already_signed: boolean | null;   // switches redline copy to "document this" mode
  move_in_date: string | null;      // ISO date
}

export interface DocumentMeta {
  page_count: number;
  word_count: number;
  extraction_method: ExtractionMethod;
  extraction_confidence: number;    // 0.0–1.0
  truncated: boolean;               // true if doc exceeded processing cap
  master_lease_attached: boolean;   // sublease analyses only
}

// ---------------------------------------------------------------------------
// §3 Flag
// ---------------------------------------------------------------------------

export interface Flag {
  id: string;                       // sha256(rule_id + normalized_excerpt)[:16]
  rule_id: string;                  // e.g. "IND_DEFEND_UNCAPPED"
  category: Category;
  tier: Tier;
  nuclear: boolean;                 // §6.1 — set by the rule table, not computed

  excerpt: string;                  // verbatim, max 400 chars, ellipsized at clause bounds
  span: { start: number; end: number; page: number | null };

  headline: string;                 // <= 60 chars, e.g. "You pay their legal fees"
  plain_english: string;            // 1–2 sentences, second person, no legalese
  why_it_matters: string;           // 2–3 sentences, concrete scenario

  exposure: Exposure;
  scoring: Scoring;
  deviation: Deviation;
  redline: Redline;
  detection: Detection;
}

/** §3.1 — `is_uncapped: true` forces `scoring.severity = 5`. */
export interface Exposure {
  basis: ExposureBasis;
  multiple_of_rent: number | null;  // computed from clause terms + context
  amount_cents: number | null;      // multiple_of_rent * monthly_rent_cents, or explicit fee
  is_uncapped: boolean;             // duty to defend, unlimited indemnity
  worst_case_note: string;          // "if you break the lease in month 3"
}

/** §3.2 */
export interface Scoring {
  severity: Severity;
  likelihood: number;               // 0.2–1.0, from rule table, one decimal
  asymmetry: Asymmetry;
  raw: number;                      // §5.4: (severity / 5) * likelihood * asymmetry
  normalized: number;               // 0–100 integer: round(100 * raw / 1.5)
  band: Band;
}

/**
 * §3.3 — how far the clause sits from ordinary market practice.
 * An observation, not a legal conclusion. Fixed per `rule_id` in the rule table.
 */
export interface Deviation {
  status: DeviationStatus;
  norm_note: string;                // "Most residential leases exclude the landlord's own negligence from indemnity."
}

/** §3.4 */
export interface Redline {
  action: RedlineAction;
  ask: string;                      // one sentence the user can send as-is
  suggested_language: string | null;// paste-ready replacement clause
  fallback: string | null;          // what to accept if they refuse the full ask
  post_signing_note: string | null; // populated when already_signed === true
}

/** §3.5 — `llm_confidence: "low"` multiplies `likelihood` by 0.8 and sets a UI "needs review" marker. */
export interface Detection {
  method: DetectionMethod;
  pattern_ids: string[];
  llm_classification: string | null;// enum value the model returned
  llm_confidence: LlmConfidence | null;
}

// ---------------------------------------------------------------------------
// §4 Missing clauses
// ---------------------------------------------------------------------------

export interface MissingClause {
  rule_id: string;                  // "MISS_DEPOSIT_RETURN_WINDOW"
  category: Category;
  expected: string;                 // "A deadline for returning your security deposit"
  why_it_matters: string;
  norm_note: string | null;         // what comparable leases usually include here
  risk_points: number;              // 3–12, contributes to rollup at reduced weight
  ask: string;                      // how to get it added
}

// ---------------------------------------------------------------------------
// §5.5 Rollup
// ---------------------------------------------------------------------------

export interface ScoreResult {
  overall: number;                  // 0–100
  band: Band;
  aggregate_component: number;
  nuclear_floor: number;
  missing_component: number;
  category_scores: Record<Category, number>;   // same combine, per category
  total_exposure_cents: number | null;         // sum of non-overlapping worst cases
  flag_counts: { tier1: number; tier2: number; tier3: number; tier4: number; nuclear: number };
}

// ---------------------------------------------------------------------------
// §7 Summary
// ---------------------------------------------------------------------------

export interface Summary {
  verdict_line: string;             // one sentence, plain, no hedging
  top_three: string[];              // flag ids, highest normalized
  biggest_dollar_risk: string | null;
  reliability_warning: string | null;
  /** Set when the document reads like a commercial lease; the norms here are residential. Added in 1.1.0. */
  lease_kind_warning: string | null;
  negotiation_email: string;        // assembled from redline.ask of top flags
}
