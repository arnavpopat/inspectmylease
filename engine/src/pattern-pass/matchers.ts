/**
 * matchers.ts — executable form of the RULES.md §3 `expr` column.
 *
 * The pattern pass has only the document text. Each matcher therefore
 * evaluates the *pattern-detectable* conjuncts of its rule's expression and
 * surfaces a candidate; conjuncts that need `LeaseContext`, `DocumentMeta`,
 * or LLM `extracted_values` are listed in `residual` and resolved by later
 * pipeline stages (SCHEMA.md §8 steps 4–5). This is the spec's design: the
 * primitives are deliberately over-inclusive and the classification step
 * rejects false positives.
 *
 * Numeric thresholds that are readable directly from the clause text
 * (notice days, guest-stay days, holdover multipliers, insurance dollar
 * minimums) are parsed here in code. When the number is present and fails
 * the threshold the rule does not fire; when it is absent or unparseable the
 * rule still fires so the model can extract it.
 *
 * Rules the pattern pass cannot anchor to a span at all are listed in
 * `UNMATCHABLE_RULES`. A completeness test asserts every active rule is in
 * exactly one of the two tables.
 */

import { PATTERNS, type PatternId } from "../patterns";
import type { RuleId } from "../rules";

export interface WindowCtx {
  /** The clause window text (normalized). */
  readonly text: string;
  /** The whole normalized document. */
  readonly doc: string;
  /** Does primitive `p` match anywhere in the window? */
  has(p: PatternId): boolean;
  /** Index in the window of the first match of `p`, or -1. */
  first(p: PatternId): number;
  /** Number of non-overlapping matches of `p` in the window. */
  count(p: PatternId): number;
  /** Ad-hoc regex against the window. */
  test(re: RegExp): boolean;
  /** Ad-hoc regex against the whole document. */
  docTest(re: RegExp): boolean;
}

export interface RuleMatcher {
  readonly rule_id: RuleId;
  /** §2 primitives this rule references; those that hit are reported in `pattern_ids`. */
  readonly patterns: readonly PatternId[];
  /** Pattern-detectable conjuncts of the rule's `expr`. */
  fires(w: WindowCtx): boolean;
  /**
   * For document-wide absence rules anchored to a recurring term (e.g.
   * "security deposit"): emit only from the window with the most matches
   * of `patterns[0]`, so one absence yields one candidate.
   */
  readonly anchorOnce?: true;
  /** Conjuncts deferred to later stages. Documentation only. */
  readonly residual?: string;
}

// ---------------------------------------------------------------------------
// Global-flag copies of primitives for enumeration (never mutate `PATTERNS`).
// ---------------------------------------------------------------------------

const GLOBAL: Partial<Record<PatternId, RegExp>> = {};
export function globalPattern(id: PatternId): RegExp {
  let re = GLOBAL[id];
  if (re === undefined) {
    const src = PATTERNS[id];
    re = new RegExp(src.source, src.flags.includes("g") ? src.flags : src.flags + "g");
    GLOBAL[id] = re;
  }
  re.lastIndex = 0;
  return re;
}

// ---------------------------------------------------------------------------
// Ad-hoc fragments referenced by §3 expressions (not §2 primitives).
// ---------------------------------------------------------------------------

const CAP_LANGUAGE =
  /\b(cap(?:ped)?|limit(?:ed)?|not\s+(?:to\s+)?exceed(?:ing)?|maximum|up\s+to)\b[^.]{0,60}\$\s?\d|\$\s?\d[^.]{0,40}\b(cap|maximum|limit)\b|shall\s+not\s+exceed/i;
const RECIPROCAL_INDEMNITY =
  /\b(landlord|lessor|owner)\s+(shall|agrees?\s+to|will)\s+(indemnify|defend|hold)\b|mutual(?:ly)?\s+(indemnif|hold)|each\s+party\s+(shall|agrees?\s+to)\s+indemnify/i;
const SURVIVES = /\bsurviv\w+/i;
const TIME_LIMIT =
  /\b(\d+|one|two|three|four|five|six|twelve|eighteen)\s+(year|month)s?\b|until\s+[^.]{0,40}\b(expir|statute|limitations)/i;
const COMMON_AREA = /common\s+area|stairwell|parking|hallway|lobby/i;
const INSURANCE_WORDS = /\binsurance\b|liability\s+coverage|\bpolicy\b|\bcoverage\b/i;
const TERMINATION_LANGUAGE = /\bterminat\w*|\bevict\w*|\bdefault\b|grounds\s+for/i;
/**
 * A waiver that preserves whatever notice the law already requires. Very
 * common in form leases ("Except when notice or demand is required by
 * statute, you waive..."), and it leaves the protections that matter in
 * place, so NUC_WAIVE_NOTICE_CURE does not fire on it (calibration
 * 2026-09-16).
 */
/**
 * The waiver must actually run from the tenant. `P_WAIVE_NOTICE` is loose
 * enough to match a landlord's anti-waiver clause ("our response doesn't
 * waive the written-notice requirement") and a rent-waiver heading, both of
 * which are the opposite of the risk (calibration 2026-09-16).
 */
const TENANT_WAIVES = /\b(you|tenant|resident|lessee|undersigned)\b[^.]{0,90}\bwaiv(e|es|ing|ed)\b|\bwaiv(e|es|ed)\b[^.]{0,40}\bby\s+(you|tenant|resident|lessee)\b/i;
const NOT_A_WAIVER = /\b(does\s+not|doesn'?t|do\s+not|don'?t|shall\s+not|will\s+not|no|never)\s+(be\s+deemed\s+(a|to)\s+)?waiv\w*/i;

const STATUTORY_CARVEOUT =
  /\b(except|unless|other\s+than)\b[^.]{0,90}\b(required|provided|mandated|prescribed)\s+by\s+(law|statute|applicable\s+law)|\bexcept\s+as\s+(otherwise\s+)?(required|provided)\s+by\s+law/i;
/**
 * A re-let clause that ends the tenant's liability when the unit is
 * re-rented, or that credits mitigation, or that offers a buyout. This is
 * the ordinary form and the very limit SCHEMA's own redline asks for, so it
 * scores as TERM_RELET_MITIGATED rather than open-ended liability.
 */
const MITIGATION_LIMIT =
  /\bwhichever\s+(comes|occurs)\s+first\b|\bno\s+longer\s+(responsible|liable)\b|\bless\s+any\s+mitigation\b|\bduty\s+to\s+mitigate\b|\breasonable\s+(efforts|attempts)\s+to\s+re-?(let|rent)\b|\bliabilit\w+\s+(shall\s+)?(end|cease|terminate)\b|\bbuy-?out\b/i;
const NON_DISTURBANCE = /non-?\s?disturbance/i;
const TENANT_LIABILITY =
  /\b(tenant|lessee|resident)s?\b[^.]{0,80}\b(liable|responsible|shall\s+pay|remain\w*\s+(?:liable|obligated)|continue\s+to\s+pay|shall\s+owe)\b|\b(liable|responsible)\b[^.]{0,60}\b(rent|balance|deficiency)\b/i;
const TENANT_TERMINATION_RIGHT =
  /\b(tenant|lessee|resident|either\s+party)s?\b[^.]{0,80}\b(may\s+terminate|right\s+to\s+terminate|may\s+cancel|notice\s+(?:of\s+intent\s+)?to\s+vacate|non-?renewal)\b/i;
const RETURN_TIMELINE =
  /\b(return|refund)\w*\b[^.]{0,80}\b\d{1,3}\s*(\(\w+\)\s*)?days?\b|\bwithin\s+\d{1,3}\s*(\(\w+\)\s*)?days?\b[^.]{0,80}\b(deposit|refund|return)/i;
const ITEMIZATION = /itemiz\w+|written\s+(statement|accounting|list)\s+of\s+(deductions|charges|damages)|receipts?\s+for/i;
const NORMAL_WEAR = /\b(ordinary|normal|reasonable)\s+wear\b/i;
const NORMAL_WEAR_EXCLUDED =
  /\b(except(?:ing)?|excluding|other\s+than|exclusive\s+of|less|beyond|not\s+including|reasonable|normal|ordinary)\s+(?:for\s+)?(?:ordinary|normal|reasonable)?\s*wear/i;
const CHARGE_LANGUAGE = /\b(charge|charged|deduct|deducted|withh|responsib|liable|pay|cost)\w*/i;
const GRACE_PERIOD =
  /grace\s+period|\bafter\s+the\s+\d{1,2}(st|nd|rd|th)\b|by\s+the\s+\d{1,2}(st|nd|rd|th)\s+(day\s+)?of|within\s+\d{1,2}\s*(\(\w+\)\s*)?days?\s+(of|after)\s+the\s+due/i;
const PAYMENT_METHOD_FEE =
  /\b(convenience|processing|portal|transaction|online\s+payment|electronic\s+payment|card|service)\s+fee\b/i;
const PAYMENT_METHOD_ONLY =
  /\b(only|must|shall|exclusively|required\s+to)\b[^.]{0,60}\b(pay|paid|payment|portal|online|electronic)/i;
const GUARANTY_CAP =
  /\b(not\s+(?:to\s+)?exceed|capped|maximum|limited\s+to)\b|\$\s?\d|\b(expire|terminate|end)s?\b[^.]{0,60}\b(initial\s+term|end\s+of\s+the\s+(?:initial\s+)?term|\d+\s+months)/i;
const BINDING_ARBITRATION = /\bbinding\b|\bmandatory\b|\bexclusive\b/i;
const LANDLORD_ONLY_FEES =
  /\b(tenant|lessee|resident)s?\s+(shall|agrees?\s+to|will|must)\s+(pay|reimburse|be\s+(?:liable|responsible))\b[^.]{0,80}attorney|\b(landlord|lessor|owner)'?s?\s+(?:reasonable\s+)?attorney/i;
const MUTUAL_FEES = /\b(either|each)\s+party\b|\bmutual/i;
const SHOWING = /\bshow\w*\b[^.]{0,40}\bprospective\b/i;
const NOTICE_PERIOD = /\b\d{1,3}\s*(\(\w+\)\s*)?(hours?|days?)\b[^.]{0,40}\bnotice\b|\bnotice\b[^.]{0,40}\b\d{1,3}\s*(\(\w+\)\s*)?(hours?|days?)\b/i;
const CONSENT = /\bconsent\b/i;
const DEPOSIT_HELD_BY_SUBLESSOR =
  /\b(held|retain|kept|deposit)\w*\b[^.]{0,60}\b(by|with)\s+(the\s+)?(sublessor|sublandlord|original\s+tenant|prime\s+tenant)\b|\b(sublessor|sublandlord)\s+(shall|will|may)\s+(hold|retain|keep)\b/i;
const SUBLESSOR_WORDS = /\bsublessor\b|\bsublandlord\b|\bsubtenant\b|\bsublessee\b|\bsublease\b/i;

// ---------------------------------------------------------------------------
// Number extraction from clause text (code, not model).
// ---------------------------------------------------------------------------

const DAYS_CAPTURE = /(\d{1,3})\s*(?:\(\w+\)\s*)?days?\b/gi;

/** Every "N days" figure in the text, in order. */
export function extractDays(text: string): number[] {
  const out: number[] = [];
  DAYS_CAPTURE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = DAYS_CAPTURE.exec(text)) !== null) out.push(Number(m[1]));
  return out;
}

/** Notice-window day counts from P_NOTICE_WINDOW matches. */
export function extractNoticeDays(text: string): number[] {
  const re = globalPattern("P_NOTICE_WINDOW");
  const out: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.push(Number(m[1]));
  return out;
}

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
};
// Longest first: regex alternation takes the first match at a position, so
// "four" listed before "fourteen" would read "fourteen" as 4.
const NUMBER = "(\\d{1,2}|fourteen|thirteen|nineteen|eighteen|seventeen|sixteen|fifteen|twelve|eleven|twenty|thirty|ten|nine|eight|seven|six|five|four|three|two|one)";
const GUEST_MENTION = /guest\w*/gi;
const DAY_COUNT = new RegExp(NUMBER + "\\s*(?:\\w+\\s+){0,2}?(?:days?|nights?)", "gi");
/** "in any calendar year", "in a 12-month period", "per year", "annually". */
const ANNUAL_WINDOW = /\b(?:calendar\s+year|12[-\s]month|twelve[-\s]month|per\s+year|each\s+year|annually|any\s+year)\b/i;

const toNumber = (raw: string): number | undefined =>
  /^\d+$/.test(raw) ? Number(raw) : NUMBER_WORDS[raw.toLowerCase()];

/**
 * Guest-stay thresholds in days, read from the sentence around each mention
 * of a guest. Scanning forward from the mention (rather than requiring the
 * number to sit right after the word) catches a clause that states two
 * limits, as real leases do: "more than seven consecutive days or more than
 * fourteen total days in any calendar year".
 */
export function extractGuestDays(text: string): number[] {
  const out: number[] = [];
  GUEST_MENTION.lastIndex = 0;
  let g: RegExpExecArray | null;
  let scannedTo = -1;
  while ((g = GUEST_MENTION.exec(text)) !== null) {
    const from = Math.max(g.index, scannedTo);
    const window = text.slice(from, g.index + 200);
    DAY_COUNT.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = DAY_COUNT.exec(window)) !== null) {
      const n = toNumber(m[1]!);
      if (n !== undefined) out.push(n);
    }
    scannedTo = g.index + 200;
  }
  return out;
}

/**
 * Is a stated limit restrictive? A per-stay limit under two weeks is the
 * spec's threshold. A limit counted across a whole year is a different and
 * much tighter thing: "14 total nights in a 12-month period" allows a
 * fortnight of visitors for the entire year, so it is judged against a
 * larger number.
 */
export function guestLimitIsTight(text: string, days: readonly number[]): boolean {
  if (days.length === 0) return true; // a limit we cannot read still deserves a look
  const cap = ANNUAL_WINDOW.test(text) ? 30 : 14;
  return days.some((d) => d < cap);
}

const MULT_PERCENT = /(\d{3})\s*(?:%|percent)/gi;
const MULT_TIMES = /(\d(?:\.\d+)?)\s*(?:x\b|times)/gi;
const MULT_WORDS: readonly [RegExp, number][] = [
  [/one\s+and\s+(?:one[-\s])?half|1\s*1\/2|1\s*½/i, 1.5],
  [/\bdouble\b|\btwice\b|\btwo\s+times\b/i, 2],
  [/\btriple\b|\bthree\s+times\b/i, 3],
];

/** Largest rent multiplier stated in the text, or null when none is stated. */
export function extractMultiplier(text: string): number | null {
  let best: number | null = null;
  const consider = (v: number): void => {
    if (Number.isFinite(v) && (best === null || v > best)) best = v;
  };
  MULT_PERCENT.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MULT_PERCENT.exec(text)) !== null) consider(Number(m[1]) / 100);
  MULT_TIMES.lastIndex = 0;
  while ((m = MULT_TIMES.exec(text)) !== null) consider(Number(m[1]));
  for (const [re, v] of MULT_WORDS) if (re.test(text)) consider(v);
  return best;
}

const DOLLARS = /\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?\s*(k|m|mm|million|thousand)?\b/gi;

/** Every dollar figure in the text, in cents-free whole dollars. */
export function extractDollars(text: string): number[] {
  const out: number[] = [];
  DOLLARS.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = DOLLARS.exec(text)) !== null) {
    let v = Number(m[1]!.replace(/,/g, ""));
    const suffix = m[2]?.toLowerCase();
    if (suffix === "k" || suffix === "thousand") v *= 1_000;
    else if (suffix === "m" || suffix === "mm" || suffix === "million") v *= 1_000_000;
    out.push(v);
  }
  return out;
}

const TENANT_WORD = /\b(tenant|lessee|resident)s?\b/i;
const LANDLORD_WORD = /\b(landlord|lessor|owner|management|manager)\b/i;
const EITHER_PARTY = /\b(either|each|both)\s+part(y|ies)\b/i;
const NOTICE_WORD = /\bnotice\b/i;

/**
 * Per-sentence attribution of notice windows to tenant vs landlord.
 * Returns the largest day count attributed to each side.
 */
export function noticeWindowsByParty(text: string): { tenant: number | null; landlord: number | null } {
  let tenant: number | null = null;
  let landlord: number | null = null;
  for (const sentence of text.split(/(?<=[.;:])\s+/)) {
    if (!NOTICE_WORD.test(sentence) || EITHER_PARTY.test(sentence)) continue;
    const days = extractDays(sentence);
    if (days.length === 0) continue;
    const maxDays = Math.max(...days);
    const t = sentence.search(TENANT_WORD);
    const l = sentence.search(LANDLORD_WORD);
    if (t === -1 && l === -1) continue;
    const tenantOwns = t !== -1 && (l === -1 || t < l);
    if (tenantOwns) tenant = tenant === null ? maxDays : Math.max(tenant, maxDays);
    else landlord = landlord === null ? maxDays : Math.max(landlord, maxDays);
  }
  return { tenant, landlord };
}

// ---------------------------------------------------------------------------
// The matcher table — one entry per pattern-detectable rule, §3 order.
// ---------------------------------------------------------------------------

const indemnityBase = (w: WindowCtx): boolean => w.has("P_INDEMNIFY") || w.has("P_HOLD_HARMLESS");

export const MATCHERS: readonly RuleMatcher[] = [
  // §3.1 Indemnity ---------------------------------------------------------
  {
    rule_id: "IND_COVERS_LANDLORD_NEGLIGENCE",
    patterns: ["P_INDEMNIFY", "P_HOLD_HARMLESS", "P_REGARDLESS_OF_CAUSE", "P_LANDLORD_NEGLIGENCE"],
    fires: (w) => indemnityBase(w) && (w.has("P_REGARDLESS_OF_CAUSE") || w.has("P_LANDLORD_NEGLIGENCE")),
  },
  {
    rule_id: "IND_DEFEND_UNCAPPED",
    patterns: ["P_DEFEND_DUTY"],
    fires: (w) => w.has("P_DEFEND_DUTY") && !w.test(CAP_LANGUAGE),
  },
  {
    rule_id: "IND_BROAD_SCOPE",
    patterns: ["P_INDEMNIFY", "P_HOLD_HARMLESS", "P_ANY_AND_ALL_CLAIMS"],
    fires: (w) => indemnityBase(w) && w.has("P_ANY_AND_ALL_CLAIMS"),
  },
  {
    rule_id: "IND_ONE_WAY",
    patterns: ["P_INDEMNIFY"],
    fires: (w) => w.has("P_INDEMNIFY") && !w.docTest(RECIPROCAL_INDEMNITY),
  },
  {
    rule_id: "IND_SURVIVES_INDEFINITELY",
    patterns: ["P_INDEMNIFY"],
    fires: (w) => w.has("P_INDEMNIFY") && w.test(SURVIVES) && !w.test(TIME_LIMIT),
  },
  {
    rule_id: "IND_COMMON_AREAS",
    patterns: ["P_INDEMNIFY", "P_HOLD_HARMLESS"],
    fires: (w) => indemnityBase(w) && w.test(COMMON_AREA),
  },
  {
    rule_id: "INS_ADDITIONAL_INSURED",
    patterns: ["P_ADDITIONAL_INSURED"],
    fires: (w) => w.has("P_ADDITIONAL_INSURED"),
  },
  {
    rule_id: "INS_SUBROGATION_WAIVER",
    patterns: ["P_SUBROGATION"],
    fires: (w) => w.has("P_SUBROGATION"),
  },
  {
    rule_id: "INS_LIMITS_EXCESSIVE",
    patterns: [],
    fires: (w) => w.test(INSURANCE_WORDS) && extractDollars(w.text).some((d) => d > 500_000),
  },
  {
    rule_id: "SUB_MASTER_LEASE_INDEMNITY",
    patterns: ["P_SUBLESSOR_INDEMNITY"],
    fires: (w) => w.has("P_SUBLESSOR_INDEMNITY"),
    residual: 'lease_type === "sublease" ∧ ¬document.master_lease_attached',
  },

  // §3.2 Nuclear / rights waivers -----------------------------------------
  { rule_id: "NUC_CONFESSION_JUDGMENT", patterns: ["P_CONFESS_JUDGMENT"], fires: (w) => w.has("P_CONFESS_JUDGMENT") },
  { rule_id: "NUC_RENT_ACCELERATION", patterns: ["P_ACCELERATE"], fires: (w) => w.has("P_ACCELERATE") },
  { rule_id: "NUC_SELF_HELP_EVICTION", patterns: ["P_SELF_HELP"], fires: (w) => w.has("P_SELF_HELP") },
  {
    rule_id: "NUC_WAIVE_NOTICE_CURE",
    patterns: ["P_WAIVE_NOTICE"],
    fires: (w) => w.has("P_WAIVE_NOTICE") && w.test(TENANT_WAIVES) && !w.test(NOT_A_WAIVER) && !w.test(STATUTORY_CARVEOUT),
  },
  { rule_id: "WAIVE_HABITABILITY", patterns: ["P_WAIVE_HABITABILITY"], fires: (w) => w.has("P_WAIVE_HABITABILITY") },
  { rule_id: "NUC_PROPERTY_LIEN", patterns: ["P_LIEN"], fires: (w) => w.has("P_LIEN") },
  { rule_id: "NUC_UNILATERAL_MOD", patterns: ["P_UNILATERAL_MOD"], fires: (w) => w.has("P_UNILATERAL_MOD") },
  { rule_id: "NUC_CRIME_FREE", patterns: ["P_CRIME_FREE"], fires: (w) => w.has("P_CRIME_FREE") },
  {
    rule_id: "USE_ARREST_TERMINATION",
    patterns: ["P_ARREST"],
    fires: (w) => w.has("P_ARREST") && w.test(TERMINATION_LANGUAGE),
  },
  { rule_id: "RIGHTS_ESTOPPEL", patterns: ["P_ESTOPPEL"], fires: (w) => w.has("P_ESTOPPEL") },
  {
    rule_id: "RIGHTS_SUBORDINATION",
    patterns: ["P_SUBORDINATION"],
    fires: (w) => w.has("P_SUBORDINATION") && !w.test(NON_DISTURBANCE),
  },
  {
    rule_id: "RIGHTS_VAGUE_NUISANCE",
    patterns: ["P_NUISANCE", "P_SOLE_DISCRETION"],
    fires: (w) => w.has("P_NUISANCE") && w.has("P_SOLE_DISCRETION"),
  },

  // §3.3 Termination, renewal, holdover -----------------------------------
  {
    rule_id: "TERM_RELET_LIABILITY",
    patterns: ["P_RELET"],
    fires: (w) => w.has("P_RELET") && w.test(TENANT_LIABILITY) && !w.test(MITIGATION_LIMIT),
  },
  {
    rule_id: "TERM_RELET_MITIGATED",
    patterns: ["P_RELET"],
    fires: (w) => w.has("P_RELET") && w.test(TENANT_LIABILITY) && w.test(MITIGATION_LIMIT),
  },
  {
    rule_id: "TERM_LIQUIDATED_EXCESSIVE",
    patterns: ["P_LIQUIDATED"],
    fires: (w) => w.has("P_LIQUIDATED"),
    residual: "fee > 2× monthly rent (needs extracted fee and LeaseContext.monthly_rent_cents; exactly one of the two TERM_LIQUIDATED_* candidates survives)",
  },
  {
    rule_id: "TERM_LIQUIDATED_STANDARD",
    patterns: ["P_LIQUIDATED"],
    fires: (w) => w.has("P_LIQUIDATED"),
    residual: "fee ≤ 2× monthly rent (see TERM_LIQUIDATED_EXCESSIVE)",
  },
  {
    rule_id: "TERM_HOLDOVER_PENALTY",
    patterns: ["P_HOLDOVER"],
    fires: (w) => {
      if (!w.has("P_HOLDOVER")) return false;
      const mult = extractMultiplier(w.text);
      return mult === null ? true : mult >= 1.5;
    },
    residual: "multiplier ≥ 1.5× rent when stated as a dollar figure rather than a multiple",
  },
  {
    rule_id: "RENEW_AUTO_WITH_WINDOW",
    patterns: ["P_AUTO_RENEW", "P_NOTICE_WINDOW"],
    fires: (w) => w.has("P_AUTO_RENEW") && extractNoticeDays(w.text).some((d) => d >= 45),
  },
  {
    rule_id: "RENEW_AUTO_NO_EXIT",
    patterns: ["P_AUTO_RENEW", "P_MONTH_TO_MONTH"],
    fires: (w) => w.has("P_AUTO_RENEW") && !w.has("P_MONTH_TO_MONTH") && !w.test(TENANT_TERMINATION_RIGHT),
  },
  {
    rule_id: "RENEW_NOTICE_ASYMMETRIC",
    patterns: ["P_NOTICE_WINDOW"],
    fires: (w) => {
      if (!w.has("P_NOTICE_WINDOW")) return false;
      const { tenant, landlord } = noticeWindowsByParty(w.text);
      return tenant !== null && landlord !== null && tenant > landlord;
    },
  },

  // §3.4 Deposit -----------------------------------------------------------
  {
    rule_id: "DEP_NO_RETURN_DEADLINE",
    patterns: ["P_DEPOSIT"],
    fires: (w) => w.has("P_DEPOSIT") && !w.docTest(RETURN_TIMELINE),
    anchorOnce: true,
  },
  {
    rule_id: "DEP_NONREFUNDABLE_LABELED_DEPOSIT",
    patterns: ["P_DEPOSIT", "P_NONREFUNDABLE"],
    fires: (w) => w.has("P_DEPOSIT") && w.has("P_NONREFUNDABLE"),
  },
  { rule_id: "DEP_AUTO_DEDUCTION", patterns: ["P_AUTO_DEDUCT"], fires: (w) => w.has("P_AUTO_DEDUCT") },
  {
    rule_id: "DEP_NO_ITEMIZATION",
    patterns: ["P_DEPOSIT"],
    fires: (w) => w.has("P_DEPOSIT") && !w.docTest(ITEMIZATION),
    anchorOnce: true,
  },
  {
    rule_id: "DEP_NORMAL_WEAR_CHARGED",
    patterns: ["P_DEPOSIT"],
    fires: (w) =>
      w.has("P_DEPOSIT") && w.test(NORMAL_WEAR) && w.test(CHARGE_LANGUAGE) && !w.test(NORMAL_WEAR_EXCLUDED),
  },

  // §3.5 Fees and rent -----------------------------------------------------
  {
    rule_id: "FEE_LATE_DAILY_COMPOUND",
    patterns: ["P_LATE_FEE", "P_DAILY_FEE"],
    fires: (w) => w.has("P_LATE_FEE") && w.has("P_DAILY_FEE"),
  },
  {
    rule_id: "FEE_NO_GRACE_PERIOD",
    patterns: ["P_LATE_FEE"],
    fires: (w) => w.has("P_LATE_FEE") && !w.test(GRACE_PERIOD),
  },
  { rule_id: "FEE_JUNK_RECURRING", patterns: ["P_JUNK_FEE"], fires: (w) => w.has("P_JUNK_FEE") },
  { rule_id: "FEE_RUBS_ALLOCATION", patterns: ["P_RUBS"], fires: (w) => w.has("P_RUBS") },
  {
    rule_id: "RENT_MIDTERM_INCREASE",
    patterns: ["P_ESCALATION"],
    fires: (w) => w.has("P_ESCALATION"),
    residual: "increase falls within the fixed term (needs LeaseContext.term_months)",
  },
  {
    rule_id: "RENT_PAYMENT_METHOD_FEE",
    patterns: [],
    fires: (w) => w.test(PAYMENT_METHOD_FEE) && w.test(PAYMENT_METHOD_ONLY),
    residual: "the fee-bearing method is the only accepted method (model confirms)",
  },

  // §3.6 Liability, maintenance, use, entry, dispute -----------------------
  {
    rule_id: "LIAB_JOINT_SEVERAL",
    patterns: ["P_JOINT_SEVERAL"],
    fires: (w) => w.has("P_JOINT_SEVERAL"),
    residual: "LeaseContext.tenant_count > 1",
  },
  {
    rule_id: "LIAB_GUARANTY_UNLIMITED",
    patterns: ["P_GUARANTY"],
    fires: (w) => w.has("P_GUARANTY") && !w.test(GUARANTY_CAP),
  },
  {
    rule_id: "MAINT_SHIFT_MAJOR_SYSTEMS",
    patterns: ["P_REPAIR_TENANT", "P_HVAC_APPLIANCE"],
    fires: (w) => w.has("P_REPAIR_TENANT") && w.has("P_HVAC_APPLIANCE"),
  },
  { rule_id: "MAINT_THRESHOLD_TENANT_PAYS", patterns: ["P_REPAIR_THRESHOLD"], fires: (w) => w.has("P_REPAIR_THRESHOLD") },
  { rule_id: "MAINT_AS_IS", patterns: ["P_AS_IS"], fires: (w) => w.has("P_AS_IS") },
  { rule_id: "MAINT_ALTERATION_RESTORE", patterns: ["P_ALTERATION_RESTORE"], fires: (w) => w.has("P_ALTERATION_RESTORE") },
  {
    rule_id: "USE_SUBLET_ABSOLUTE_BAN",
    patterns: ["P_SUBLET_BAN"],
    fires: (w) => w.has("P_SUBLET_BAN") && !w.test(CONSENT),
  },
  {
    rule_id: "USE_SUBLET_SOLE_DISCRETION",
    patterns: ["P_SUBLET_BAN", "P_SOLE_DISCRETION"],
    fires: (w) => w.has("P_SUBLET_BAN") && w.has("P_SOLE_DISCRETION"),
  },
  {
    rule_id: "USE_GUEST_BECOMES_OCCUPANT",
    patterns: ["P_GUEST_LIMIT"],
    fires: (w) => w.has("P_GUEST_LIMIT") && guestLimitIsTight(w.text, extractGuestDays(w.text)),
  },
  { rule_id: "USE_GUEST_FEE", patterns: ["P_GUEST_FEE"], fires: (w) => w.has("P_GUEST_FEE") },
  {
    rule_id: "ENTRY_NO_NOTICE",
    patterns: ["P_ENTRY", "P_NO_NOTICE_ENTRY"],
    fires: (w) => w.has("P_ENTRY") && w.has("P_NO_NOTICE_ENTRY"),
  },
  {
    rule_id: "ENTRY_SHOWING_UNRESTRICTED",
    patterns: ["P_ENTRY"],
    fires: (w) => w.has("P_ENTRY") && w.test(SHOWING) && !w.test(NOTICE_PERIOD),
  },
  {
    rule_id: "DISP_ARBITRATION_MANDATORY",
    patterns: ["P_ARBITRATION"],
    fires: (w) => w.has("P_ARBITRATION") && w.test(BINDING_ARBITRATION),
  },
  { rule_id: "DISP_CLASS_WAIVER", patterns: ["P_CLASS_WAIVER"], fires: (w) => w.has("P_CLASS_WAIVER") },
  { rule_id: "DISP_JURY_WAIVER", patterns: ["P_JURY_WAIVER"], fires: (w) => w.has("P_JURY_WAIVER") },
  {
    rule_id: "DISP_FEES_ONE_WAY",
    patterns: ["P_ATTORNEY_FEES", "P_PREVAILING_PARTY"],
    fires: (w) =>
      w.has("P_ATTORNEY_FEES") && !w.has("P_PREVAILING_PARTY") && w.test(LANDLORD_ONLY_FEES) && !w.test(MUTUAL_FEES),
  },
  {
    rule_id: "DISP_VENUE_DISTANT",
    patterns: ["P_VENUE"],
    fires: (w) => w.has("P_VENUE"),
    residual: "venue outside the property's county (needs LeaseContext.city/state; model extracts the named venue)",
  },

  // §3.7 Sublease-specific --------------------------------------------------
  {
    rule_id: "SUB_MASTER_NOT_ATTACHED",
    patterns: ["P_MASTER_LEASE"],
    fires: (w) => w.has("P_MASTER_LEASE"),
    anchorOnce: true,
    residual: 'lease_type === "sublease" ∧ ¬document.master_lease_attached',
  },
  {
    rule_id: "SUB_DEPOSIT_HELD_BY_SUBLESSOR",
    patterns: ["P_DEPOSIT"],
    fires: (w) => w.has("P_DEPOSIT") && w.test(DEPOSIT_HELD_BY_SUBLESSOR) && w.docTest(SUBLESSOR_WORDS),
    residual: 'lease_type === "sublease"',
  },
];

/**
 * Rules with no span to anchor to. They describe an absence across the
 * whole document or a comparison against data outside the text, so they are
 * evaluated by the missing-clause / context stage, not the pattern pass.
 */
export const UNMATCHABLE_RULES: Readonly<Record<string, string>> = {
  TERM_NO_EXIT_RIGHT: "absence of any early-termination clause; needs LeaseContext.term_months",
  SUB_NO_LANDLORD_CONSENT: "absence of owner consent language across the whole document",
  SUB_TERM_EXCEEDS_MASTER: "compares the sublease end date with a master lease end date not in the text",
  SUB_NO_DEFAULT_PROTECTION: "absence of any subtenant protection clause across the whole document",
};
