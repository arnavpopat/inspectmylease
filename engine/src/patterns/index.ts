/**
 * patterns/index.ts — the pattern primitives from RULES.md §2.
 *
 * Each primitive is a case-insensitive regex applied to normalized text
 * (RULES.md §1.1). They are deliberately over-inclusive: the LLM
 * classification step (RULES.md §7) is what rejects false positives.
 *
 * None of these carry the `g` flag, so they hold no `lastIndex` state and
 * are safe to share across calls.
 */

// --- Indemnity / insurance -------------------------------------------------

export const P_HOLD_HARMLESS = /hold\s+(the\s+)?(landlord|lessor|owner|sublessor)[^.]{0,80}harmless/i;
export const P_INDEMNIFY = /\bindemnif(y|ies|ication)\b/i;
export const P_DEFEND_DUTY = /\bdefend\b[^.]{0,60}\b(landlord|lessor|owner)\b/i;
export const P_ANY_AND_ALL_CLAIMS = /any\s+and\s+all\s+(claims|liabilit|damages|losses)/i;
export const P_REGARDLESS_OF_CAUSE = /regardless\s+of\s+(the\s+)?(cause|fault|negligence)|whether\s+or\s+not\s+caused\s+by/i;
export const P_LANDLORD_NEGLIGENCE = /(negligence|willful\s+misconduct|act\s+or\s+omission)[^.]{0,40}(of|by)\s+(landlord|lessor|owner)/i;
export const P_ADDITIONAL_INSURED = /additional\s+insured/i;
export const P_SUBROGATION = /waiv\w+[^.]{0,40}subrogation/i;

// --- Nuclear / rights waivers ---------------------------------------------

export const P_CONFESS_JUDGMENT = /confess\w*\s+judgment|cognovit|warrant\s+of\s+attorney/i;
export const P_ACCELERATE = /acceler\w+|entire\s+(remaining\s+)?(balance|rent|term)[^.]{0,40}(due|payable)\s+immediately/i;
export const P_SELF_HELP = /(change|re-?key|replace)\s+the\s+locks|enter\s+and\s+take\s+possession|remove\s+(tenant'?s?\s+)?(property|belongings)[^.]{0,60}without/i;
export const P_WAIVE_NOTICE = /waiv\w+[^.]{0,60}(notice|demand|right\s+to\s+cure)/i;
export const P_WAIVE_HABITABILITY = /waiv\w+[^.]{0,60}(habitab|implied\s+warrant)/i;
export const P_AS_IS = /\bas[-\s]is\b|in\s+its\s+present\s+condition/i;
export const P_LIEN = /\blien\b[^.]{0,60}(personal\s+property|belongings|goods)/i;
export const P_UNILATERAL_MOD = /(landlord|lessor|owner)\s+may[^.]{0,60}(modify|amend|change|alter)[^.]{0,40}(rules|terms|lease|fees)/i;
export const P_SOLE_DISCRETION = /sole\s+(and\s+absolute\s+)?discretion/i;

// --- Renewal / termination / holdover -------------------------------------

export const P_AUTO_RENEW = /automatically\s+(renew|extend|continue)|shall\s+renew\s+for/i;
export const P_NOTICE_WINDOW = /(\d{1,3})\s*(\(\w+\)\s*)?days?[^.]{0,60}(written\s+)?notice/i;
export const P_MONTH_TO_MONTH = /month[-\s]to[-\s]month/i;
export const P_RELET = /re-?let|re-?rent|until\s+a\s+(new\s+)?tenant/i;
export const P_LIQUIDATED = /liquidated\s+damages|termination\s+fee|early\s+(termination|cancellation)\s+(fee|charge)/i;
export const P_HOLDOVER = /holdover|hold\s+over|remain\w*\s+in\s+possession\s+after/i;

// --- Liability ------------------------------------------------------------

export const P_JOINT_SEVERAL = /joint\w*\s+and\s+several\w*/i;
export const P_GUARANTY = /guarant(y|or|ee)\b/i;

// --- Deposit --------------------------------------------------------------

export const P_DEPOSIT = /security\s+deposit|damage\s+deposit/i;
export const P_NONREFUNDABLE = /non-?refundable/i;
export const P_AUTO_DEDUCT = /(carpet\s+clean|repaint|painting|cleaning\s+fee)[^.]{0,80}(deduct|withheld|charged)|shall\s+be\s+deducted/i;

// --- Fees -----------------------------------------------------------------

export const P_LATE_FEE = /late\s+(fee|charge|payment\s+penalty)/i;
export const P_DAILY_FEE = /per\s+day|each\s+day|daily\s+(fee|charge)/i;
export const P_RUBS = /ratio\s+utility|rubs\b|allocat\w+[^.]{0,40}utilit/i;
export const P_JUNK_FEE = /(admin\w*|amenity|technology|valet\s+trash|pest\s+control|package)\s+fee/i;

// --- Dispute --------------------------------------------------------------

export const P_ARBITRATION = /arbitrat\w+/i;
export const P_CLASS_WAIVER = /class\s+(action|arbitration)[^.]{0,40}waiv|waiv\w+[^.]{0,40}class\s+action/i;
export const P_JURY_WAIVER = /waiv\w+[^.]{0,60}(trial\s+by\s+jury|jury\s+trial)/i;
export const P_ATTORNEY_FEES = /attorney\w*'?s?\s+fees/i;
export const P_PREVAILING_PARTY = /prevailing\s+party/i;
export const P_VENUE = /(venue|jurisdiction|forum)[^.]{0,60}(shall\s+be|exclusive)/i;

// --- Entry ----------------------------------------------------------------

export const P_ENTRY = /(enter|entry|access)[^.]{0,80}(premises|unit|apartment)/i;
export const P_NO_NOTICE_ENTRY = /without\s+(prior\s+)?notice|at\s+any\s+time/i;

// --- Maintenance ----------------------------------------------------------

export const P_REPAIR_TENANT = /tenant\s+(shall\s+be\s+)?(responsible\s+for|shall\s+(maintain|repair))/i;
export const P_HVAC_APPLIANCE = /hvac|air\s+condition|furnace|water\s+heater|appliance|plumbing/i;
export const P_REPAIR_THRESHOLD = /repairs?\s+(under|up\s+to|not\s+exceeding|less\s+than)\s*\$?\s*\d/i;

// --- Use / conduct --------------------------------------------------------

export const P_CRIME_FREE = /crime[-\s]free|one[-\s]strike|drug[-\s]free\s+(housing|addendum)/i;
export const P_ARREST = /\barrest\w*\b|police\s+(contact|activity|report)/i;
export const P_NUISANCE = /\bnuisance\b|disturb\w+[^.]{0,40}(other\s+tenants|neighbors)/i;
/**
 * Widened 2026-09-16 from live leases. The original required a digit
 * immediately before "days", so it missed "more than seven consecutive
 * days" (a spelled-out number) and "no more than 14 total nights" (a word
 * between the number and the unit). It also only knew "shall not
 * exceed/remain", missing "no guest may stay ... for more than".
 */
export const P_GUEST_LIMIT =
  /guest\w*[^.]{0,80}(?:\d{1,2}|fourteen|thirteen|nineteen|eighteen|seventeen|sixteen|fifteen|twelve|eleven|twenty|thirty|ten|nine|eight|seven|six|five|four|three|two|one)\s*(?:\w+\s+){0,2}(?:days?|nights?)|guest\w*[^.]{0,80}(?:shall\s+not|may\s+not|must\s+not|no\s+longer\s+than|not\s+to)\s*(?:\w+\s+){0,3}(?:exceed|remain|stay)/i;

/** A charge tied to having guests, such as a per-night guest fee. */
export const P_GUEST_FEE = /\bguests?\b[^.]{0,60}\b(?:fee|charge|surcharge)\b|\b(?:fee|charge|surcharge)\b[^.]{0,60}\bguests?\b/i;
export const P_SUBLET_BAN = /(shall\s+not|may\s+not|prohibited\s+from)[^.]{0,40}(sublet|sublease|assign)/i;

// --- Sublease -------------------------------------------------------------

export const P_MASTER_LEASE = /master\s+lease|prime\s+lease|overlease|original\s+lease/i;
export const P_SUBLESSOR_INDEMNITY = /indemnif\w+[^.]{0,80}(sublessor|sublandlord|original\s+tenant|prime\s+tenant)/i;

// --- Rent / alterations / commercial-style devices ------------------------

export const P_ESCALATION = /(rent\s+shall\s+)?increase[^.]{0,60}(\d+\s*%|annually|each\s+year)/i;
export const P_ALTERATION_RESTORE = /restore[^.]{0,60}original\s+condition|remove\s+all\s+(alterations|fixtures)/i;
export const P_ESTOPPEL = /estoppel\s+certificate/i;
export const P_SUBORDINATION = /subordinat\w+[^.]{0,60}(mortgage|deed\s+of\s+trust|lender)/i;

// ---------------------------------------------------------------------------
// Registry — every primitive keyed by its id, in RULES.md §2 order.
// ---------------------------------------------------------------------------

export const PATTERNS = {
  P_HOLD_HARMLESS,
  P_INDEMNIFY,
  P_DEFEND_DUTY,
  P_ANY_AND_ALL_CLAIMS,
  P_REGARDLESS_OF_CAUSE,
  P_LANDLORD_NEGLIGENCE,
  P_ADDITIONAL_INSURED,
  P_SUBROGATION,
  P_CONFESS_JUDGMENT,
  P_ACCELERATE,
  P_SELF_HELP,
  P_WAIVE_NOTICE,
  P_WAIVE_HABITABILITY,
  P_AS_IS,
  P_LIEN,
  P_UNILATERAL_MOD,
  P_SOLE_DISCRETION,
  P_AUTO_RENEW,
  P_NOTICE_WINDOW,
  P_MONTH_TO_MONTH,
  P_RELET,
  P_LIQUIDATED,
  P_HOLDOVER,
  P_JOINT_SEVERAL,
  P_GUARANTY,
  P_DEPOSIT,
  P_NONREFUNDABLE,
  P_AUTO_DEDUCT,
  P_LATE_FEE,
  P_DAILY_FEE,
  P_RUBS,
  P_JUNK_FEE,
  P_ARBITRATION,
  P_CLASS_WAIVER,
  P_JURY_WAIVER,
  P_ATTORNEY_FEES,
  P_PREVAILING_PARTY,
  P_VENUE,
  P_ENTRY,
  P_NO_NOTICE_ENTRY,
  P_REPAIR_TENANT,
  P_HVAC_APPLIANCE,
  P_REPAIR_THRESHOLD,
  P_CRIME_FREE,
  P_ARREST,
  P_NUISANCE,
  P_GUEST_LIMIT,
  P_GUEST_FEE,
  P_SUBLET_BAN,
  P_MASTER_LEASE,
  P_SUBLESSOR_INDEMNITY,
  P_ESCALATION,
  P_ALTERATION_RESTORE,
  P_ESTOPPEL,
  P_SUBORDINATION,
} as const satisfies Record<`P_${string}`, RegExp>;

export type PatternId = keyof typeof PATTERNS;
