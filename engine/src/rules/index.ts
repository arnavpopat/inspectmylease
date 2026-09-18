/**
 * rules/index.ts — the rule table from RULES.md §3 as typed data.
 *
 * One entry per `rule_id`. Each entry carries:
 *   - tier / nuclear / likelihood / sev_override / asymmetry  (RULES.md §3)
 *   - deviation { status, norm_note }                          (RULES.md §5)
 *   - redline { action, ask, suggested_language, fallback,
 *               post_signing_note }                            (RULES.md §4)
 *
 * `expr` is the boolean expression from §3, kept verbatim as documentation
 * for the matcher. `patterns` lists which §2 primitives the expression
 * references so the pattern pass knows what to run. Conditions that go
 * beyond primitives (document-wide checks, numeric thresholds from
 * `extracted_values`, `LeaseContext` gates) are described in `expr` and
 * left to the matcher.
 *
 * Deviation notes for families without a specific entry in §5.1–5.2 use the
 * §5.3 family defaults, as the spec directs until a rule is implemented.
 *
 * Redlines are templates: `{rent}`, `{state}`, `{deposit}` are interpolated
 * from `LeaseContext` at assembly time. `post_signing_note` is the template
 * text swapped in when `already_signed === true`.
 *
 * Copy rule (SCHEMA.md §9): nothing in `norm_note`, `ask`, `fallback`, or
 * `post_signing_note` asserts that a clause is illegal, void, or
 * unenforceable.
 *
 * Rules are additive. Never delete one; deprecate with `active: false`.
 */

import type { Asymmetry, Category, Deviation, Redline, Severity, Tier } from "../types";
import type { PatternId } from "../patterns";

export interface RuleDefinition {
  rule_id: string;
  category: Category;
  tier: Tier;
  nuclear: boolean;
  /** One decimal, 0.2–1.0. */
  likelihood: number;
  /** Null ⇒ severity computed from `exposure.multiple_of_rent` (SCHEMA.md §5.1). */
  sev_override: Severity | null;
  /** Default asymmetry; LLM `one_way && !has_cap` may raise to 1.5. */
  asymmetry: Asymmetry;
  /**
   * One sentence describing what kind of problem this rule finds.
   *
   * Nothing renders it today: an anonymous viewer sees counts by severity
   * and no finding at all. It is kept as the one sentence that could safely
   * describe this rule to someone who has not paid. See RULES.md §3.0.
   * Authored once per rule and deliberately generic: it names the area of
   * the lease and which way the risk runs, and nothing else. It carries no
   * number, never quotes the lease, and never varies by analysis. It is a
   * separate field, not a shortened `plain_english`; nothing truncates or
   * paraphrases prose at runtime to produce it.
   */
  teaser: string;
  /** §2 primitives referenced by `expr`. */
  patterns: readonly PatternId[];
  /** Boolean expression from RULES.md §3, verbatim. */
  expr: string;
  /** Only evaluated when `lease_type === "sublease"`. */
  sublease_only: boolean;
  deviation: Deviation;
  redline: Redline;
  active: boolean;
}

// ---------------------------------------------------------------------------
// §5.3 family default deviation notes
// ---------------------------------------------------------------------------

const DEV_TERM_RENEW: Deviation = {
  status: "uncommon",
  norm_note: "Exit and renewal terms vary widely between leases; this one is more restrictive than most.",
};
const DEV_DEP: Deviation = {
  status: "uncommon",
  norm_note: "Deposit handling varies, but most leases state a return timeline and itemize deductions.",
};
const DEV_FEE_RENT: Deviation = {
  status: "standard",
  norm_note: "Fee structures vary between landlords; this one adds cost beyond base rent.",
};
const DEV_SHIFT: Deviation = {
  status: "uncommon",
  norm_note: "This shifts more responsibility to the tenant than a typical residential lease does.",
};
const DEV_DISP: Deviation = {
  status: "standard",
  norm_note: "Arbitration and venue clauses are widespread, though they change how disputes get resolved.",
};
const DEV_SUB: Deviation = {
  status: "aggressive",
  norm_note: "Subleases routinely leave the subtenant with less protection than a direct lease would.",
};

// Shared post-signing notes (RULES.md §4 examples).
const PSN_DEPOSIT_PHOTOS =
  "Photograph every room before move-in and email the file to the landlord with a timestamp; this clause makes deposit disputes turn on your evidence.";
const PSN_REPAIRS_IN_WRITING =
  "Put every repair request in writing and keep the thread.";
const PSN_KEEP_COMMS =
  "Keep every written communication with the landlord; in a dispute, the documents you can produce are what matter.";
const PSN_INSURANCE =
  "Keep renter's insurance with liability coverage active for the full term and report any incident on the property to your insurer immediately.";

// ---------------------------------------------------------------------------
// The table
// ---------------------------------------------------------------------------

export const RULES = [
  // =========================================================================
  // §3.1 Indemnity
  // =========================================================================
  {
    rule_id: "IND_COVERS_LANDLORD_NEGLIGENCE",
    category: "indemnity",
    teaser: "This lease shifts the cost of claims onto you, including ones the landlord's own conduct caused.",
    tier: 2,
    nuclear: true,
    likelihood: 0.4,
    sev_override: 5,
    asymmetry: 1.5,
    patterns: ["P_INDEMNIFY", "P_HOLD_HARMLESS", "P_REGARDLESS_OF_CAUSE", "P_LANDLORD_NEGLIGENCE"],
    expr: "(P_INDEMNIFY ∨ P_HOLD_HARMLESS) ∧ (P_REGARDLESS_OF_CAUSE ∨ P_LANDLORD_NEGLIGENCE)",
    sublease_only: false,
    deviation: {
      status: "rare",
      norm_note:
        "Most residential leases limit indemnity to harm the tenant or their guests caused. Extending it to the landlord's own conduct is unusual.",
    },
    redline: {
      action: "add_carveout",
      ask: "Add an exception so the indemnity excludes claims arising from the Landlord's own negligence or willful misconduct.",
      suggested_language:
        "Tenant shall indemnify and hold Landlord harmless from claims arising from Tenant's negligence or willful misconduct, excluding any claim arising in whole or in part from the negligence or willful misconduct of Landlord or its agents.",
      fallback: "Cap total indemnity exposure at one month's rent.",
      post_signing_note: PSN_INSURANCE,
    },
    active: true,
  },
  {
    // Calibration 2026-09-16: demoted from nuclear. On real management-company
    // leases this fires on boilerplate limited to claims the tenant caused
    // (main indemnity, pet and amenity addenda). A duty to defend that also
    // covers the landlord's own negligence is caught by
    // IND_COVERS_LANDLORD_NEGLIGENCE, which stays nuclear and wins precedence.
    rule_id: "IND_DEFEND_UNCAPPED",
    category: "indemnity",
    teaser: "This lease makes you pay for the landlord's legal defense, with no dollar limit written in.",
    tier: 2,
    nuclear: false,
    likelihood: 0.4,
    sev_override: 4,
    asymmetry: 1.5,
    patterns: ["P_DEFEND_DUTY"],
    expr: "P_DEFEND_DUTY ∧ ¬(cap language in window)",
    sublease_only: false,
    deviation: {
      status: "uncommon",
      norm_note:
        "Large landlords' form leases often add a duty to defend on top of indemnity; smaller landlords' leases usually do not, and a dollar cap is rare either way.",
    },
    redline: {
      action: "strike",
      ask: "Remove the duty to defend; indemnity alone is enough.",
      suggested_language: "Tenant shall have no duty to defend Landlord.",
      fallback: "Cap defense costs at {rent}.",
      post_signing_note:
        "Confirm your renter's policy includes liability coverage that would fund a defense, and report any incident on the property to your insurer immediately.",
    },
    active: true,
  },
  {
    rule_id: "IND_BROAD_SCOPE",
    category: "indemnity",
    teaser: "This lease makes you cover a far wider range of claims than the ones you control.",
    tier: 2,
    nuclear: false,
    likelihood: 0.4,
    sev_override: 4,
    asymmetry: 1.25,
    patterns: ["P_INDEMNIFY", "P_HOLD_HARMLESS", "P_ANY_AND_ALL_CLAIMS"],
    expr: "(P_INDEMNIFY ∨ P_HOLD_HARMLESS) ∧ P_ANY_AND_ALL_CLAIMS",
    sublease_only: false,
    deviation: {
      status: "aggressive",
      norm_note: "\"Any and all claims\" language sweeps in events well beyond what the tenant controls.",
    },
    redline: {
      action: "replace",
      ask: "Narrow the indemnity to claims arising from your own negligence or willful misconduct, replacing the \"any and all claims\" language.",
      suggested_language: null,
      fallback: "Add an exception for claims caused by the Landlord, its agents, or other tenants.",
      post_signing_note:
        "Keep written records of every condition you report to the landlord so you can show which events were outside your control.",
    },
    active: true,
  },
  {
    rule_id: "IND_ONE_WAY",
    category: "indemnity",
    teaser: "Protection here runs from you to the landlord, and not back the other way.",
    tier: 2,
    nuclear: false,
    likelihood: 0.4,
    sev_override: 3,
    asymmetry: 1.5,
    patterns: ["P_INDEMNIFY"],
    expr: "P_INDEMNIFY ∧ no reciprocal indemnity anywhere in document",
    sublease_only: false,
    deviation: {
      status: "uncommon",
      norm_note:
        "Residential indemnity is usually one-directional, but the absence of any reciprocal obligation is worth seeing.",
    },
    redline: {
      action: "replace",
      ask: "Make the indemnity mutual so the Landlord indemnifies you for claims arising from the Landlord's own conduct.",
      suggested_language: null,
      fallback: "Add a carve-out excluding claims caused by the Landlord or its agents.",
      post_signing_note: PSN_INSURANCE,
    },
    active: true,
  },
  {
    rule_id: "IND_SURVIVES_INDEFINITELY",
    category: "indemnity",
    teaser: "An obligation here outlives the lease, with no end date attached.",
    tier: 2,
    nuclear: false,
    likelihood: 0.3,
    sev_override: 3,
    asymmetry: 1.5,
    patterns: ["P_INDEMNIFY"],
    expr: "P_INDEMNIFY ∧ /surviv\\w+/ ∧ no time limit in window",
    sublease_only: false,
    deviation: {
      status: "aggressive",
      norm_note: "Obligations that outlive the lease usually carry a time limit. This one does not.",
    },
    redline: {
      action: "add_cap",
      ask: "Limit the survival of the indemnity to one year after the lease ends.",
      suggested_language: null,
      fallback: "Two years, limited to claims that arose during the tenancy.",
      post_signing_note:
        "Keep your renter's policy and your move-out records for at least a year after you leave; claims under this clause can arrive after move-out.",
    },
    active: true,
  },
  {
    rule_id: "IND_COMMON_AREAS",
    category: "indemnity",
    teaser: "This lease extends your responsibility into shared areas the landlord maintains.",
    tier: 2,
    nuclear: false,
    likelihood: 0.4,
    sev_override: 4,
    asymmetry: 1.5,
    patterns: ["P_INDEMNIFY", "P_HOLD_HARMLESS"],
    expr: "(P_INDEMNIFY ∨ P_HOLD_HARMLESS) ∧ /common\\s+area|stairwell|parking|hallway|lobby/",
    sublease_only: false,
    deviation: {
      status: "rare",
      norm_note:
        "Common areas are maintained by the landlord, so tenant indemnity for injuries there is out of step with who controls the space.",
    },
    redline: {
      action: "add_carveout",
      ask: "Exclude common areas the Landlord controls, such as stairwells, hallways, lobbies, and parking, from the indemnity.",
      suggested_language: null,
      fallback: "Limit common-area indemnity to injuries caused by you or your guests.",
      post_signing_note:
        "Report unsafe common-area conditions in writing and keep the thread; it shows who knew about a hazard and when.",
    },
    active: true,
  },
  {
    rule_id: "INS_ADDITIONAL_INSURED",
    category: "indemnity",
    teaser: "This lease puts the landlord on your insurance policy, so claims can be paid from it.",
    tier: 2,
    nuclear: false,
    likelihood: 0.8,
    sev_override: 2,
    asymmetry: 1.25,
    patterns: ["P_ADDITIONAL_INSURED"],
    expr: "P_ADDITIONAL_INSURED",
    sublease_only: false,
    deviation: {
      status: "standard",
      norm_note:
        "Naming the landlord as an additional insured is routine, though it shifts claims onto your policy.",
    },
    redline: {
      action: "negotiate",
      ask: "Limit the additional-insured requirement to liability coverage only, and confirm the Landlord will not make claims on your policy for its own negligence.",
      suggested_language: null,
      fallback: "Accept the requirement but ask the Landlord to carry its own liability coverage and say so in the lease.",
      post_signing_note:
        "Ask your insurer to add the landlord as an additional insured and keep the endorsement with your lease.",
    },
    active: true,
  },
  {
    rule_id: "INS_SUBROGATION_WAIVER",
    category: "indemnity",
    teaser: "This lease limits what your own insurer can do after paying a claim.",
    tier: 3,
    nuclear: false,
    likelihood: 0.3,
    sev_override: 3,
    asymmetry: 1.25,
    patterns: ["P_SUBROGATION"],
    expr: "P_SUBROGATION",
    sublease_only: false,
    deviation: {
      status: "uncommon",
      norm_note:
        "Waiving subrogation blocks your insurer from recovering from the landlord, which raises your future premiums.",
    },
    redline: {
      action: "strike",
      ask: "Remove the waiver of subrogation, or make it mutual so the Landlord's insurer also waives claims against you.",
      suggested_language: null,
      fallback: "Make the waiver mutual.",
      post_signing_note:
        "Tell your insurer the lease includes a subrogation waiver before you file any claim; some policies require notice.",
    },
    active: true,
  },
  {
    rule_id: "INS_LIMITS_EXCESSIVE",
    category: "indemnity",
    teaser: "The insurance this lease requires is set higher than a standard renter's policy provides.",
    tier: 2,
    nuclear: false,
    likelihood: 0.8,
    sev_override: 2,
    asymmetry: 1.25,
    patterns: [],
    expr: "insurance minimum > $500k in window",
    sublease_only: false,
    deviation: {
      status: "uncommon",
      norm_note:
        "Typical residential leases ask for $100k–$300k liability coverage. Higher minimums can be hard to obtain.",
    },
    redline: {
      action: "add_cap",
      ask: "Reduce the required liability coverage to $100,000, which is what standard renter's policies carry.",
      suggested_language: null,
      fallback: "Reduce the required coverage to $300,000.",
      post_signing_note:
        "Get a quote at the required limit now; if it is unavailable, ask the landlord in writing to accept your current coverage.",
    },
    active: true,
  },
  {
    rule_id: "SUB_MASTER_LEASE_INDEMNITY",
    category: "sublease_specific",
    teaser: "This sublease makes you cover obligations under an agreement you have not been shown.",
    tier: 2,
    nuclear: true,
    likelihood: 0.5,
    sev_override: 5,
    asymmetry: 1.5,
    patterns: ["P_SUBLESSOR_INDEMNITY"],
    expr: "P_SUBLESSOR_INDEMNITY ∧ lease_type === \"sublease\" ∧ ¬document.master_lease_attached",
    sublease_only: true,
    deviation: {
      status: "rare",
      norm_note:
        "Agreeing to cover obligations under a contract you have not been shown is unusual in any agreement.",
    },
    redline: {
      action: "request_disclosure",
      ask: "Provide a copy of the master lease, and limit the indemnity to obligations you have seen and to your own conduct.",
      suggested_language: null,
      fallback: "Limit the indemnity to your own conduct during the sublease term, regardless of what the master lease says.",
      post_signing_note:
        "Ask the sublessor in writing for the master lease now and keep the request; you cannot manage an obligation you have not read.",
    },
    active: true,
  },

  // =========================================================================
  // §3.2 Nuclear / rights waivers
  // =========================================================================
  {
    rule_id: "NUC_CONFESSION_JUDGMENT",
    category: "rights_waiver",
    teaser: "This lease lets the landlord pursue a money judgment against you without the usual chance to respond.",
    tier: 3,
    nuclear: true,
    likelihood: 0.2,
    sev_override: 5,
    asymmetry: 1.5,
    patterns: ["P_CONFESS_JUDGMENT"],
    expr: "P_CONFESS_JUDGMENT",
    sublease_only: false,
    deviation: {
      status: "rare",
      norm_note: "Almost never appears in modern residential leases.",
    },
    redline: {
      action: "strike",
      ask: "Remove the confession of judgment clause entirely.",
      suggested_language: null,
      fallback: null,
      post_signing_note:
        "Keep proof of every rent payment and every notice you send; this clause makes your records the only check on a claim against you.",
    },
    active: true,
  },
  {
    rule_id: "NUC_RENT_ACCELERATION",
    category: "termination",
    teaser: "This lease can make the rest of the term's rent fall due all at once.",
    tier: 1,
    nuclear: true,
    likelihood: 0.4,
    sev_override: 5,
    asymmetry: 1.5,
    patterns: ["P_ACCELERATE"],
    expr: "P_ACCELERATE",
    sublease_only: false,
    deviation: {
      status: "rare",
      norm_note: "Common in commercial leases, seldom in residential ones.",
    },
    redline: {
      action: "strike",
      ask: "Remove the acceleration clause so a missed payment does not make the rest of the term's rent due at once.",
      suggested_language: null,
      fallback:
        "Limit acceleration to two months' rent and require the Landlord to credit any rent collected from a replacement tenant.",
      post_signing_note:
        "Set up automatic rent payments and keep the confirmations; a single late payment can trigger the full remaining balance.",
    },
    active: true,
  },
  {
    rule_id: "NUC_SELF_HELP_EVICTION",
    category: "rights_waiver",
    teaser: "This lease lets the landlord remove you or your belongings outside the usual court process.",
    tier: 3,
    nuclear: true,
    likelihood: 0.3,
    sev_override: 5,
    asymmetry: 1.5,
    patterns: ["P_SELF_HELP"],
    expr: "P_SELF_HELP",
    sublease_only: false,
    deviation: {
      status: "rare",
      norm_note: "Standard residential leases route removal through a court process.",
    },
    redline: {
      action: "strike",
      ask: "Remove the language allowing the Landlord to change locks, remove property, or retake the unit without a court order.",
      suggested_language: null,
      fallback: null,
      post_signing_note:
        "If you are ever locked out or find belongings removed, photograph everything immediately, keep receipts for any costs, and contact a local tenants' rights organization.",
    },
    active: true,
  },
  {
    rule_id: "NUC_WAIVE_NOTICE_CURE",
    category: "rights_waiver",
    teaser: "This lease gives up the warning and the chance to fix a problem that normally comes first.",
    tier: 3,
    nuclear: true,
    likelihood: 0.4,
    sev_override: 5,
    asymmetry: 1.5,
    patterns: ["P_WAIVE_NOTICE"],
    expr: "P_WAIVE_NOTICE",
    sublease_only: false,
    deviation: {
      status: "rare",
      norm_note: "Leases normally give you a defined window to fix a problem before termination.",
    },
    redline: {
      action: "replace",
      ask: "Replace the waiver with a written 10-day notice-and-cure period for any default.",
      suggested_language: null,
      fallback: "Any defined cure period, with notice delivered in writing.",
      post_signing_note:
        "Pay rent early and respond to every landlord communication in writing the same day; the lease gives you no formal window to fix a problem.",
    },
    active: true,
  },
  {
    rule_id: "WAIVE_HABITABILITY",
    category: "rights_waiver",
    teaser: "This lease gives up the landlord's promise to keep the home livable.",
    tier: 3,
    nuclear: true,
    likelihood: 0.4,
    sev_override: 5,
    asymmetry: 1.5,
    patterns: ["P_WAIVE_HABITABILITY"],
    expr: "P_WAIVE_HABITABILITY",
    sublease_only: false,
    deviation: {
      status: "rare",
      norm_note: "Leases typically state the landlord's maintenance obligations rather than disclaim them.",
    },
    redline: {
      action: "strike",
      ask: "Remove the habitability waiver and add an express obligation for the Landlord to keep the unit in livable condition.",
      suggested_language: null,
      fallback: null,
      post_signing_note:
        "Document the unit's condition at move-in with dated photos and report every habitability problem in writing.",
    },
    active: true,
  },
  {
    rule_id: "NUC_PROPERTY_LIEN",
    category: "rights_waiver",
    teaser: "This lease lets the landlord claim your belongings as security for money owed.",
    tier: 2,
    nuclear: true,
    likelihood: 0.2,
    sev_override: 5,
    asymmetry: 1.5,
    patterns: ["P_LIEN"],
    expr: "P_LIEN",
    sublease_only: false,
    deviation: {
      status: "rare",
      norm_note:
        "Claiming a security interest in a tenant's belongings is far outside ordinary residential practice.",
    },
    redline: {
      action: "strike",
      ask: "Remove the lien on personal property.",
      suggested_language: null,
      fallback: null,
      post_signing_note:
        "Keep an inventory with photos of your belongings and receipts for anything valuable.",
    },
    active: true,
  },
  {
    rule_id: "NUC_UNILATERAL_MOD",
    category: "rights_waiver",
    teaser: "This lease lets the landlord change the terms during the term without your agreement.",
    tier: 3,
    nuclear: true,
    likelihood: 0.6,
    sev_override: 4,
    asymmetry: 1.5,
    patterns: ["P_UNILATERAL_MOD"],
    expr: "P_UNILATERAL_MOD",
    sublease_only: false,
    deviation: {
      status: "aggressive",
      norm_note: "Most leases require both signatures to change terms mid-lease.",
    },
    redline: {
      action: "replace",
      ask: "Require that any change to the lease terms, rules, or fees be agreed to in writing by both parties.",
      suggested_language: null,
      fallback: "Allow rule changes only with 30 days' written notice and no change to rent, fees, or term.",
      post_signing_note:
        "Save every notice of a rule or fee change with the date received, and object in writing to any change that affects money or your exit rights.",
    },
    active: true,
  },
  {
    // Calibration 2026-09-16: demoted from nuclear and narrowed to the
    // addendum itself. Crime-free addenda appear in most large-landlord
    // leases and are often required by the city. The version that ends the
    // lease on an arrest or police contact alone is USE_ARREST_TERMINATION.
    rule_id: "NUC_CRIME_FREE",
    category: "use",
    teaser: "This lease adds a conduct addendum that can end the tenancy.",
    tier: 3,
    nuclear: false,
    likelihood: 0.3,
    sev_override: 3,
    asymmetry: 1.5,
    patterns: ["P_CRIME_FREE"],
    expr: "P_CRIME_FREE",
    sublease_only: false,
    deviation: {
      status: "standard",
      norm_note:
        "Crime-free addenda are common in large-landlord leases and often required by the city. The part worth reading is what counts as a trigger.",
    },
    redline: {
      action: "add_carveout",
      ask: "Confirm the addendum requires a conviction, or at least written notice and a chance to respond, before any termination under it.",
      suggested_language: null,
      fallback: "Add that police contact you initiated is never a trigger.",
      post_signing_note:
        "If you need to call the police, follow up with the landlord in writing explaining that you initiated the contact.",
    },
    active: true,
  },
  {
    // Added 2026-09-16 (split from NUC_CRIME_FREE): the aggressive variant.
    rule_id: "USE_ARREST_TERMINATION",
    category: "use",
    teaser: "This lease can end the tenancy over police contact, without waiting for a conviction.",
    tier: 3,
    nuclear: false,
    likelihood: 0.6,
    sev_override: 5,
    asymmetry: 1.5,
    patterns: ["P_ARREST"],
    expr: "P_ARREST ∧ termination language",
    sublease_only: false,
    deviation: {
      status: "aggressive",
      norm_note:
        "Most crime-free addenda limit termination to proven criminal activity. This one lets the landlord act on an arrest or police contact alone, before any conviction.",
    },
    redline: {
      action: "replace",
      ask: "Limit termination to a conviction for a crime committed on the premises, and exclude police contact you initiated.",
      suggested_language: null,
      fallback: "Require written notice and an opportunity to respond before any termination under this clause.",
      post_signing_note:
        "If you need to call the police, follow up with the landlord in writing explaining that you initiated the contact.",
    },
    active: true,
  },
  {
    rule_id: "RIGHTS_ESTOPPEL",
    category: "rights_waiver",
    teaser: "This lease requires you to sign statements about the tenancy when asked.",
    tier: 3,
    nuclear: false,
    likelihood: 0.3,
    sev_override: 2,
    asymmetry: 1.25,
    patterns: ["P_ESTOPPEL"],
    expr: "P_ESTOPPEL",
    sublease_only: false,
    deviation: {
      status: "uncommon",
      norm_note: "A commercial-lease device that occasionally migrates into residential forms.",
    },
    redline: {
      action: "add_cap",
      ask: "Limit estoppel certificates to confirming the lease date, rent, deposit, and term, with at least 10 business days to respond.",
      suggested_language: null,
      fallback: "Add a statement that silence is not treated as agreement.",
      post_signing_note:
        "If you receive an estoppel certificate, compare every line to your lease before signing and correct anything inaccurate in writing.",
    },
    active: true,
  },
  {
    rule_id: "RIGHTS_SUBORDINATION",
    category: "rights_waiver",
    teaser: "This lease ranks your tenancy behind the lender's interest in the building.",
    tier: 3,
    nuclear: false,
    likelihood: 0.2,
    sev_override: 3,
    asymmetry: 1.25,
    patterns: ["P_SUBORDINATION"],
    expr: "P_SUBORDINATION ∧ ¬/non-?disturbance/",
    sublease_only: false,
    deviation: {
      status: "uncommon",
      norm_note: "Without a non-disturbance provision, a foreclosure can end your tenancy.",
    },
    redline: {
      action: "add_carveout",
      ask: "Add a non-disturbance provision so a lender who forecloses must honor your lease for its remaining term.",
      suggested_language: null,
      fallback: "Add a right to end the lease without penalty if the property is foreclosed.",
      post_signing_note:
        "Keep proof of your deposit and rent payments; a new owner after foreclosure may ask for it.",
    },
    active: true,
  },
  {
    rule_id: "RIGHTS_VAGUE_NUISANCE",
    category: "rights_waiver",
    teaser: "This lease lets the landlord judge your conduct by a standard that is not defined.",
    tier: 3,
    nuclear: false,
    likelihood: 0.4,
    sev_override: 4,
    asymmetry: 1.5,
    patterns: ["P_NUISANCE", "P_SOLE_DISCRETION"],
    expr: "P_NUISANCE ∧ P_SOLE_DISCRETION",
    sublease_only: false,
    deviation: {
      status: "aggressive",
      norm_note: "Termination triggers are normally defined; sole-discretion standards are not.",
    },
    redline: {
      action: "replace",
      ask: "Replace the sole-discretion standard with a defined list of conduct, written notice, and a chance to fix the problem before termination.",
      suggested_language: null,
      fallback: "Require written notice stating the specific complaint and a 10-day period to address it.",
      post_signing_note: "Respond to any complaint from the landlord in writing and keep the thread.",
    },
    active: true,
  },

  // =========================================================================
  // §3.3 Termination, renewal, holdover
  // =========================================================================
  {
    // Calibration 2026-09-16: narrowed to open-ended liability. A clause that
    // ends liability when the unit is re-rented, credits mitigation, or
    // offers a buyout is TERM_RELET_MITIGATED.
    rule_id: "TERM_RELET_LIABILITY",
    category: "termination",
    teaser: "Leaving early under this lease keeps rent running with no clear end.",
    tier: 1,
    nuclear: false,
    likelihood: 0.6,
    sev_override: null,
    asymmetry: 1.25,
    patterns: ["P_RELET"],
    expr: "P_RELET ∧ tenant liability language",
    sublease_only: false,
    deviation: DEV_TERM_RENEW,
    redline: {
      action: "replace",
      ask: "Replace open-ended re-let liability with a flat early termination fee of two months' rent.",
      suggested_language: null,
      fallback:
        "Add a duty for the Landlord to make reasonable efforts to re-rent, with your liability ending when a new tenant takes possession.",
      post_signing_note:
        "If you need to leave early, give written notice as soon as possible and send the landlord qualified replacement tenants; keep proof of every referral.",
    },
    active: true,
  },
  {
    // Added 2026-09-16 (split from TERM_RELET_LIABILITY): the ordinary form,
    // where liability ends when the unit is re-rented. This is the limit
    // SCHEMA.md's own redline for the open-ended version asks for.
    rule_id: "TERM_RELET_MITIGATED",
    category: "termination",
    teaser: "Leaving early under this lease keeps rent running until the home is filled again.",
    tier: 1,
    nuclear: false,
    likelihood: 0.6,
    sev_override: null,
    asymmetry: 1.25,
    patterns: ["P_RELET"],
    expr: "P_RELET ∧ tenant liability language ∧ mitigation limit",
    sublease_only: false,
    deviation: {
      status: "standard",
      norm_note:
        "Leases commonly make you cover rent after you leave early, ending when the unit is re-rented. This one includes that limit, which is the ordinary form.",
    },
    redline: {
      action: "negotiate",
      ask: "Confirm in writing that your rent obligation ends the day a new resident takes possession, and ask what the landlord will do to re-rent quickly.",
      suggested_language: null,
      fallback: "Ask for a flat buyout amount instead, so the cost is known up front.",
      post_signing_note:
        "If you need to leave early, give written notice as soon as possible and keep proof of every replacement tenant you refer.",
    },
    active: true,
  },
  {
    rule_id: "TERM_LIQUIDATED_EXCESSIVE",
    category: "termination",
    teaser: "The price this lease sets for leaving early is above the usual buyout.",
    tier: 1,
    nuclear: true,
    likelihood: 0.6,
    sev_override: null,
    asymmetry: 1.5,
    patterns: ["P_LIQUIDATED"],
    expr: "P_LIQUIDATED ∧ fee > 2× monthly rent",
    sublease_only: false,
    deviation: DEV_TERM_RENEW,
    redline: {
      action: "add_cap",
      ask: "Reduce the early termination fee to two months' rent, which is the typical buyout.",
      suggested_language: null,
      fallback: "Reduce it to three months' rent, with the fee ending your liability entirely.",
      post_signing_note:
        "Calendar the lease end date; if you may need to leave early, ask in writing whether the landlord will accept a replacement tenant instead of the fee.",
    },
    active: true,
  },
  {
    rule_id: "TERM_LIQUIDATED_STANDARD",
    category: "termination",
    teaser: "This lease sets a fixed price for leaving before the term ends.",
    tier: 1,
    nuclear: false,
    likelihood: 0.6,
    sev_override: null,
    asymmetry: 1.0,
    patterns: ["P_LIQUIDATED"],
    expr: "P_LIQUIDATED ∧ fee ≤ 2× monthly rent",
    sublease_only: false,
    deviation: DEV_TERM_RENEW,
    redline: {
      action: "negotiate",
      ask: "Confirm the termination fee is your only liability for leaving early, with no additional rent owed after you vacate.",
      suggested_language: null,
      fallback: null,
      post_signing_note:
        "Keep the fee amount and the notice requirement in your calendar so you can use the exit if you need it.",
    },
    active: true,
  },
  {
    rule_id: "TERM_NO_EXIT_RIGHT",
    category: "termination",
    teaser: "This lease offers no way out before the term ends, whatever changes in your life.",
    tier: 1,
    nuclear: false,
    likelihood: 0.6,
    sev_override: 3,
    asymmetry: 1.5,
    patterns: [],
    expr: "no early-termination clause anywhere ∧ term_months ≥ 12",
    sublease_only: false,
    deviation: DEV_TERM_RENEW,
    redline: {
      action: "negotiate",
      ask: "Add an early termination option with 60 days' notice and a fee of two months' rent.",
      suggested_language: null,
      fallback: "Add a right to end the lease on job relocation, military orders, or a health event, with 30 days' notice.",
      post_signing_note:
        "If you may need to leave early, raise it with the landlord in writing well before you move; a negotiated exit is easier before a missed payment.",
    },
    active: true,
  },
  {
    rule_id: "TERM_HOLDOVER_PENALTY",
    category: "termination",
    teaser: "Staying past the end date under this lease costs more than ordinary rent.",
    tier: 1,
    nuclear: false,
    likelihood: 0.4,
    sev_override: null,
    asymmetry: 1.25,
    patterns: ["P_HOLDOVER"],
    expr: "P_HOLDOVER ∧ multiplier ≥ 1.5× rent",
    sublease_only: false,
    deviation: DEV_TERM_RENEW,
    redline: {
      action: "add_cap",
      ask: "Reduce holdover rent to 125% of the monthly rent, prorated by the day.",
      suggested_language: null,
      fallback: "150% prorated daily, with no holdover charge if you have given written notice and the delay is under 7 days.",
      post_signing_note:
        "Give written move-out notice before the deadline and calendar the last day; every extra day costs more than a normal day of rent.",
    },
    active: true,
  },
  {
    rule_id: "RENEW_AUTO_WITH_WINDOW",
    category: "renewal",
    teaser: "This lease renews on its own unless you give notice well before the end.",
    tier: 1,
    nuclear: false,
    likelihood: 1.0,
    sev_override: null,
    asymmetry: 1.5,
    patterns: ["P_AUTO_RENEW", "P_NOTICE_WINDOW"],
    expr: "P_AUTO_RENEW ∧ P_NOTICE_WINDOW ≥ 45 days",
    sublease_only: false,
    deviation: DEV_TERM_RENEW,
    redline: {
      action: "replace",
      ask: "Shorten the notice window to 30 days and add a requirement that the Landlord send a written reminder 60 days before the deadline.",
      suggested_language: null,
      fallback: "Keep the window but require the reminder.",
      post_signing_note:
        "Calendar the notice deadline immediately, with a reminder two weeks before it, and send the notice in writing with proof of delivery.",
    },
    active: true,
  },
  {
    rule_id: "RENEW_AUTO_NO_EXIT",
    category: "renewal",
    teaser: "This lease renews on its own and gives you no stated way to stop it.",
    tier: 1,
    nuclear: true,
    likelihood: 0.8,
    sev_override: null,
    asymmetry: 1.5,
    patterns: ["P_AUTO_RENEW", "P_MONTH_TO_MONTH"],
    expr: "P_AUTO_RENEW ∧ ¬P_MONTH_TO_MONTH ∧ no tenant termination right",
    sublease_only: false,
    deviation: DEV_TERM_RENEW,
    redline: {
      action: "replace",
      ask: "Replace the automatic renewal with conversion to month-to-month at the end of the term, with 30 days' notice either way.",
      suggested_language: null,
      fallback: "Keep the renewal but add a tenant right to end the lease with 60 days' written notice.",
      post_signing_note:
        "Send written notice of non-renewal now if there is any chance you will move; keep proof of delivery.",
    },
    active: true,
  },
  {
    rule_id: "RENEW_NOTICE_ASYMMETRIC",
    category: "renewal",
    teaser: "This lease asks more notice from you than it asks from the landlord.",
    tier: 1,
    nuclear: false,
    likelihood: 1.0,
    sev_override: 2,
    asymmetry: 1.5,
    patterns: ["P_NOTICE_WINDOW"],
    expr: "tenant notice window > landlord notice window",
    sublease_only: false,
    deviation: DEV_TERM_RENEW,
    redline: {
      action: "replace",
      ask: "Make the notice window the same for both parties, 30 days each.",
      suggested_language: null,
      fallback: "Match the Landlord's window, whatever it is.",
      post_signing_note: "Calendar your notice deadline, which falls earlier than the landlord's.",
    },
    active: true,
  },

  // =========================================================================
  // §3.4 Deposit
  // =========================================================================
  {
    rule_id: "DEP_NO_RETURN_DEADLINE",
    category: "deposit",
    teaser: "This lease sets no deadline for returning your deposit.",
    tier: 1,
    nuclear: false,
    likelihood: 0.8,
    sev_override: null,
    asymmetry: 1.5,
    patterns: ["P_DEPOSIT"],
    expr: "P_DEPOSIT ∧ no return-timeline language",
    sublease_only: false,
    deviation: DEV_DEP,
    redline: {
      action: "add_cap",
      ask: "Add a written deadline of 21 days after move-out for return of the deposit with an itemized statement of any deductions.",
      suggested_language: null,
      fallback: "Any deadline plus the itemization requirement.",
      post_signing_note:
        "Photograph every room before move-in and email the file to the landlord with a timestamp; send a written forwarding address at move-out and keep the send confirmation.",
    },
    active: true,
  },
  {
    rule_id: "DEP_NONREFUNDABLE_LABELED_DEPOSIT",
    category: "deposit",
    teaser: "Money this lease calls a deposit is not coming back to you.",
    tier: 1,
    nuclear: false,
    likelihood: 1.0,
    sev_override: null,
    asymmetry: 1.5,
    patterns: ["P_DEPOSIT", "P_NONREFUNDABLE"],
    expr: "P_DEPOSIT ∧ P_NONREFUNDABLE",
    sublease_only: false,
    deviation: DEV_DEP,
    redline: {
      action: "replace",
      ask: "Either make the deposit refundable or relabel the non-refundable amount as a fee and state what it pays for.",
      suggested_language: null,
      fallback: "Reduce the non-refundable portion to a stated cleaning fee with a fixed amount.",
      post_signing_note:
        "Photograph every room before move-in and email the file to the landlord with a timestamp; keep the receipt showing what you paid and how it was labeled.",
    },
    active: true,
  },
  {
    rule_id: "DEP_AUTO_DEDUCTION",
    category: "deposit",
    teaser: "This lease takes set charges out of your deposit whatever condition you leave the home in.",
    tier: 1,
    nuclear: false,
    likelihood: 0.8,
    sev_override: null,
    asymmetry: 1.5,
    patterns: ["P_AUTO_DEDUCT"],
    expr: "P_AUTO_DEDUCT",
    sublease_only: false,
    deviation: DEV_DEP,
    redline: {
      action: "strike",
      ask: "Remove the automatic deductions; charges should be limited to actual damage beyond normal wear, with receipts.",
      suggested_language: null,
      fallback: "Cap the automatic charges at a stated dollar amount and waive them if the unit is returned clean.",
      post_signing_note:
        "Photograph every room before move-in and again at move-out, and email both sets to the landlord with a timestamp.",
    },
    active: true,
  },
  {
    rule_id: "DEP_NO_ITEMIZATION",
    category: "deposit",
    teaser: "This lease does not require the landlord to itemize what was taken from your deposit.",
    tier: 1,
    nuclear: false,
    likelihood: 0.8,
    sev_override: null,
    asymmetry: 1.5,
    patterns: ["P_DEPOSIT"],
    expr: "P_DEPOSIT ∧ no itemized-statement language",
    sublease_only: false,
    deviation: DEV_DEP,
    redline: {
      action: "add_cap",
      ask: "Add a requirement that any deduction come with an itemized statement and receipts.",
      suggested_language: null,
      fallback: "Itemized statement only.",
      post_signing_note:
        "Photograph every room before move-in and email the file to the landlord; request an itemized statement in writing at move-out.",
    },
    active: true,
  },
  {
    rule_id: "DEP_NORMAL_WEAR_CHARGED",
    category: "deposit",
    teaser: "This lease allows deposit charges for ordinary wear, not only for damage.",
    tier: 1,
    nuclear: false,
    likelihood: 0.8,
    sev_override: null,
    asymmetry: 1.5,
    patterns: ["P_DEPOSIT"],
    expr: "P_DEPOSIT ∧ /ordinary|normal\\s+wear/ ∧ charge language",
    sublease_only: false,
    deviation: DEV_DEP,
    redline: {
      action: "add_carveout",
      ask: "Add that deductions exclude ordinary wear and tear.",
      suggested_language: null,
      fallback: "Define ordinary wear with examples, such as minor nail holes and carpet wear in traffic areas.",
      post_signing_note:
        "Photograph every room before move-in and email the file to the landlord with a timestamp; note existing wear on the move-in checklist.",
    },
    active: true,
  },

  // =========================================================================
  // §3.5 Fees and rent
  // =========================================================================
  {
    rule_id: "FEE_LATE_DAILY_COMPOUND",
    category: "fees",
    teaser: "A late payment under this lease grows more expensive the longer it takes.",
    tier: 1,
    nuclear: false,
    likelihood: 0.8,
    sev_override: null,
    asymmetry: 1.25,
    patterns: ["P_LATE_FEE", "P_DAILY_FEE"],
    expr: "P_LATE_FEE ∧ P_DAILY_FEE",
    sublease_only: false,
    deviation: DEV_FEE_RENT,
    redline: {
      action: "add_cap",
      ask: "Replace the daily late fee with a single flat fee, capped at 5% of monthly rent.",
      suggested_language: null,
      fallback: "Cap total late fees for any month at 5% of monthly rent.",
      post_signing_note:
        "Set up automatic payment a few days before the due date; daily fees add up faster than a flat fee.",
    },
    active: true,
  },
  {
    rule_id: "FEE_NO_GRACE_PERIOD",
    category: "fees",
    teaser: "This lease charges a late fee the moment a payment is past due.",
    tier: 1,
    nuclear: false,
    likelihood: 0.8,
    sev_override: 2,
    asymmetry: 1.25,
    patterns: ["P_LATE_FEE"],
    expr: "P_LATE_FEE ∧ no grace-period language",
    sublease_only: false,
    deviation: DEV_FEE_RENT,
    redline: {
      action: "add_carveout",
      ask: "Add a 5-day grace period before any late fee applies.",
      suggested_language: null,
      fallback: "A 3-day grace period.",
      post_signing_note: "Pay before the due date; there is no grace period.",
    },
    active: true,
  },
  {
    rule_id: "FEE_JUNK_RECURRING",
    category: "fees",
    teaser: "This lease adds recurring charges on top of the rent you were quoted.",
    tier: 1,
    nuclear: false,
    likelihood: 1.0,
    sev_override: null,
    asymmetry: 1.0,
    patterns: ["P_JUNK_FEE"],
    expr: "P_JUNK_FEE",
    sublease_only: false,
    deviation: DEV_FEE_RENT,
    redline: {
      action: "request_disclosure",
      ask: "List every recurring fee with its amount and what it covers, and fold the total into the stated rent.",
      suggested_language: null,
      fallback: "Freeze the fee amounts for the full term.",
      post_signing_note:
        "Ask for a written breakdown of every recurring fee and compare it to what is charged each month.",
    },
    active: true,
  },
  {
    rule_id: "FEE_RUBS_ALLOCATION",
    category: "fees",
    teaser: "This lease bills you a share of the building's utilities rather than your own use.",
    tier: 1,
    nuclear: false,
    likelihood: 1.0,
    sev_override: 2,
    asymmetry: 1.25,
    patterns: ["P_RUBS"],
    expr: "P_RUBS",
    sublease_only: false,
    deviation: DEV_FEE_RENT,
    redline: {
      action: "request_disclosure",
      ask: "Provide the allocation formula and the last 12 months of building utility bills, and cap your share at a stated monthly amount.",
      suggested_language: null,
      fallback: "Provide the formula and the prior year's average monthly charge.",
      post_signing_note: "Ask for the allocation formula in writing and check each bill against it.",
    },
    active: true,
  },
  {
    rule_id: "RENT_MIDTERM_INCREASE",
    category: "rent",
    teaser: "This lease allows the rent to rise before the term is over.",
    tier: 1,
    nuclear: false,
    likelihood: 0.6,
    sev_override: null,
    asymmetry: 1.5,
    patterns: ["P_ESCALATION"],
    expr: "P_ESCALATION ∧ within fixed term",
    sublease_only: false,
    deviation: DEV_FEE_RENT,
    redline: {
      action: "strike",
      ask: "Remove the mid-term increase so the rent is fixed for the full term.",
      suggested_language: null,
      fallback: "Cap any increase at 3% and allow only one during the term, with 60 days' written notice.",
      post_signing_note:
        "Calendar the increase date and confirm the new amount in writing before it takes effect.",
    },
    active: true,
  },
  {
    rule_id: "RENT_PAYMENT_METHOD_FEE",
    category: "rent",
    teaser: "Paying rent under this lease carries a charge of its own.",
    tier: 1,
    nuclear: false,
    likelihood: 1.0,
    sev_override: 1,
    asymmetry: 1.25,
    patterns: [],
    expr: "fee attached to the only accepted payment method",
    sublease_only: false,
    deviation: DEV_FEE_RENT,
    redline: {
      action: "add_carveout",
      ask: "Add at least one fee-free payment method, such as ACH or check.",
      suggested_language: null,
      fallback: "Waive the fee for auto-pay.",
      post_signing_note: "Ask in writing whether a fee-free payment method exists, and keep the response.",
    },
    active: true,
  },

  // =========================================================================
  // §3.6 Liability, maintenance, use, entry, dispute
  // =========================================================================
  {
    rule_id: "LIAB_JOINT_SEVERAL",
    category: "liability",
    teaser: "This lease makes each tenant answerable for the whole rent, not just their share.",
    tier: 2,
    nuclear: false,
    likelihood: 0.4,
    sev_override: null,
    asymmetry: 1.0,
    patterns: ["P_JOINT_SEVERAL"],
    expr: "P_JOINT_SEVERAL ∧ tenant_count > 1",
    sublease_only: false,
    deviation: DEV_SHIFT,
    redline: {
      action: "negotiate",
      ask: "Ask for each tenant to be liable only for their proportionate share of rent.",
      suggested_language: null,
      fallback: "Accept joint liability but ask for a written roommate-replacement process.",
      post_signing_note:
        "Get a written roommate agreement covering rent shares and what happens if someone leaves.",
    },
    active: true,
  },
  {
    rule_id: "LIAB_GUARANTY_UNLIMITED",
    category: "liability",
    teaser: "The guarantee this lease requires carries no cap and no end date.",
    tier: 2,
    nuclear: false,
    likelihood: 0.3,
    sev_override: 4,
    asymmetry: 1.5,
    patterns: ["P_GUARANTY"],
    expr: "P_GUARANTY ∧ no cap or term limit",
    sublease_only: false,
    deviation: DEV_SHIFT,
    redline: {
      action: "add_cap",
      ask: "Cap the guaranty at two months' rent and end it when the initial term ends.",
      suggested_language: null,
      fallback: "Limit the guaranty to rent owed under the initial term only, with no renewals.",
      post_signing_note:
        "Tell the guarantor in writing what the guaranty covers and whether it extends to renewals.",
    },
    active: true,
  },
  {
    rule_id: "MAINT_SHIFT_MAJOR_SYSTEMS",
    category: "maintenance",
    teaser: "This lease moves responsibility for the building's own systems onto you.",
    tier: 2,
    nuclear: false,
    likelihood: 0.6,
    sev_override: null,
    asymmetry: 1.5,
    patterns: ["P_REPAIR_TENANT", "P_HVAC_APPLIANCE"],
    expr: "P_REPAIR_TENANT ∧ P_HVAC_APPLIANCE",
    sublease_only: false,
    deviation: DEV_SHIFT,
    redline: {
      action: "strike",
      ask: "Remove tenant responsibility for HVAC, plumbing, and appliances; these are building systems.",
      suggested_language: null,
      fallback:
        "Cap tenant repair responsibility at $100 per incident and exclude anything that fails from normal use.",
      post_signing_note:
        "Put every repair request in writing and keep the thread; note the age and condition of each appliance and system at move-in.",
    },
    active: true,
  },
  {
    rule_id: "MAINT_THRESHOLD_TENANT_PAYS",
    category: "maintenance",
    teaser: "This lease makes you pay for repairs below a set amount, whatever caused them.",
    tier: 2,
    nuclear: false,
    likelihood: 0.8,
    sev_override: null,
    asymmetry: 1.25,
    patterns: ["P_REPAIR_THRESHOLD"],
    expr: "P_REPAIR_THRESHOLD",
    sublease_only: false,
    deviation: DEV_SHIFT,
    redline: {
      action: "add_cap",
      ask: "Remove the repair threshold, or limit it to damage you caused.",
      suggested_language: null,
      fallback: "Cap tenant-paid repairs at $50 per incident and $200 per year, excluding normal wear.",
      post_signing_note:
        "Put every repair request in writing and keep the thread; ask for the invoice on anything you are charged for.",
    },
    active: true,
  },
  {
    rule_id: "MAINT_AS_IS",
    category: "maintenance",
    teaser: "This lease has you accept the home in its current state, with no promise about condition.",
    tier: 2,
    nuclear: false,
    likelihood: 0.6,
    sev_override: 3,
    asymmetry: 1.5,
    patterns: ["P_AS_IS"],
    expr: "P_AS_IS",
    sublease_only: false,
    deviation: DEV_SHIFT,
    redline: {
      action: "replace",
      ask: "Replace \"as is\" with a statement that the unit will be delivered clean, safe, and with all systems working.",
      suggested_language: null,
      fallback:
        "Attach a signed move-in checklist listing every defect, with a deadline for the Landlord to fix them.",
      post_signing_note:
        "Document the unit's condition at move-in with dated photos and put every repair request in writing.",
    },
    active: true,
  },
  {
    rule_id: "MAINT_ALTERATION_RESTORE",
    category: "maintenance",
    teaser: "This lease requires you to undo changes to the home when you leave.",
    tier: 2,
    nuclear: false,
    likelihood: 0.6,
    sev_override: 2,
    asymmetry: 1.25,
    patterns: ["P_ALTERATION_RESTORE"],
    expr: "P_ALTERATION_RESTORE",
    sublease_only: false,
    deviation: DEV_SHIFT,
    redline: {
      action: "add_carveout",
      ask: "Add that minor alterations approved in writing by the Landlord do not need to be removed at move-out.",
      suggested_language: null,
      fallback: "Limit restoration to alterations made without written approval.",
      post_signing_note: "Get written approval before any alteration and keep it with your lease.",
    },
    active: true,
  },
  {
    rule_id: "USE_SUBLET_ABSOLUTE_BAN",
    category: "use",
    teaser: "This lease bars you from handing the home to anyone else, with no process to ask.",
    tier: 2,
    nuclear: false,
    likelihood: 0.6,
    sev_override: 3,
    asymmetry: 1.5,
    patterns: ["P_SUBLET_BAN"],
    expr: "P_SUBLET_BAN ∧ ¬/consent/",
    sublease_only: false,
    deviation: DEV_SHIFT,
    redline: {
      action: "replace",
      ask: "Allow subletting or assignment with the Landlord's written consent, not to be unreasonably withheld.",
      suggested_language: null,
      fallback: "Allow a roommate replacement with written consent.",
      post_signing_note:
        "If you may need to leave early, ask the landlord in writing whether a replacement tenant would be accepted despite the clause.",
    },
    active: true,
  },
  {
    rule_id: "USE_SUBLET_SOLE_DISCRETION",
    category: "use",
    teaser: "Handing the home to someone else needs approval this lease lets the landlord refuse freely.",
    tier: 2,
    nuclear: false,
    likelihood: 0.6,
    sev_override: 3,
    asymmetry: 1.5,
    patterns: ["P_SUBLET_BAN", "P_SOLE_DISCRETION"],
    expr: "P_SUBLET_BAN ∧ P_SOLE_DISCRETION",
    sublease_only: false,
    deviation: DEV_SHIFT,
    redline: {
      action: "replace",
      ask: "Change the consent standard so it cannot be unreasonably withheld, with a response due within 10 days.",
      suggested_language: null,
      fallback: "Require the Landlord to state a reason in writing for any refusal.",
      post_signing_note:
        "If you may need to leave early, ask the landlord in writing whether a replacement tenant would be accepted despite the clause.",
    },
    active: true,
  },
  {
    rule_id: "USE_GUEST_BECOMES_OCCUPANT",
    category: "use",
    teaser: "This lease limits how long a guest may stay more tightly than most.",
    tier: 3,
    nuclear: false,
    likelihood: 0.6,
    sev_override: 3,
    asymmetry: 1.5,
    patterns: ["P_GUEST_LIMIT"],
    expr: "P_GUEST_LIMIT ∧ threshold < 14 days",
    sublease_only: false,
    deviation: DEV_SHIFT,
    redline: {
      action: "add_cap",
      ask: "Extend the guest limit to 14 consecutive days and 30 days in any six-month period.",
      suggested_language: null,
      fallback: "14 consecutive days.",
      post_signing_note:
        "Keep track of how long guests stay, and notify the landlord in writing before a guest approaches the limit.",
    },
    active: true,
  },
  {
    // Added 2026-09-16: a per-night charge for having someone stay is a
    // guest restriction enforced with money, and no rule covered it.
    rule_id: "USE_GUEST_FEE",
    category: "use",
    teaser: "This lease charges you for having a guest stay.",
    tier: 3,
    nuclear: false,
    likelihood: 0.4,
    sev_override: 4,
    asymmetry: 1.5,
    patterns: ["P_GUEST_FEE"],
    expr: "P_GUEST_FEE",
    sublease_only: false,
    deviation: {
      status: "rare",
      norm_note:
        "Residential leases usually limit how long a guest may stay. Charging a nightly fee for a guest is unusual, and the amount is often large relative to rent.",
    },
    redline: {
      action: "strike",
      ask: "Remove the guest fee. A stated limit on how long a guest may stay is the ordinary way to handle this.",
      suggested_language: null,
      fallback: "Cap the fee at a small daily amount and apply it only after a guest has stayed longer than 14 days.",
      post_signing_note:
        "Track how long guests stay, and get written approval before anyone approaches the limit, since the charge starts the moment it is passed.",
    },
    active: true,
  },
  {
    rule_id: "ENTRY_NO_NOTICE",
    category: "entry",
    teaser: "This lease lets the landlord come into your home without warning you first.",
    tier: 3,
    nuclear: false,
    likelihood: 0.8,
    sev_override: 4,
    asymmetry: 1.5,
    patterns: ["P_ENTRY", "P_NO_NOTICE_ENTRY"],
    expr: "P_ENTRY ∧ P_NO_NOTICE_ENTRY",
    sublease_only: false,
    deviation: DEV_SHIFT,
    redline: {
      action: "replace",
      ask: "Add a requirement of 24 hours' written notice before entry except in genuine emergencies.",
      suggested_language: null,
      fallback: null,
      post_signing_note:
        "Ask the landlord in writing to give 24 hours' notice as a courtesy, and log every entry you learn of.",
    },
    active: true,
  },
  {
    rule_id: "ENTRY_SHOWING_UNRESTRICTED",
    category: "entry",
    teaser: "This lease allows showings of your home without a stated notice period.",
    tier: 3,
    nuclear: false,
    likelihood: 0.6,
    sev_override: 3,
    asymmetry: 1.5,
    patterns: ["P_ENTRY"],
    expr: "P_ENTRY ∧ /show\\w+[^.]{0,40}prospective/ ∧ no notice period",
    sublease_only: false,
    deviation: DEV_SHIFT,
    redline: {
      action: "add_cap",
      ask: "Limit showings to the last 30 days of the term, with 24 hours' notice and reasonable hours.",
      suggested_language: null,
      fallback: "24 hours' notice and a stated daily window.",
      post_signing_note: "Ask in writing for a showing schedule and keep a log of entries.",
    },
    active: true,
  },
  {
    rule_id: "DISP_ARBITRATION_MANDATORY",
    category: "dispute",
    teaser: "A disagreement under this lease goes to a private decision-maker rather than a court.",
    tier: 3,
    nuclear: false,
    likelihood: 0.4,
    sev_override: 4,
    asymmetry: 1.25,
    patterns: ["P_ARBITRATION"],
    expr: "P_ARBITRATION ∧ /binding|mandatory|exclusive/",
    sublease_only: false,
    deviation: DEV_DISP,
    redline: {
      action: "strike",
      ask: "Remove mandatory arbitration, or make it optional at your election.",
      suggested_language: null,
      fallback: "Add a carve-out for small claims and require the Landlord to pay the arbitration filing fees.",
      post_signing_note: PSN_KEEP_COMMS,
    },
    active: true,
  },
  {
    rule_id: "DISP_CLASS_WAIVER",
    category: "dispute",
    teaser: "This lease stops you joining other tenants in a shared claim.",
    tier: 3,
    nuclear: false,
    likelihood: 0.3,
    sev_override: 3,
    asymmetry: 1.5,
    patterns: ["P_CLASS_WAIVER"],
    expr: "P_CLASS_WAIVER",
    sublease_only: false,
    deviation: DEV_DISP,
    redline: {
      action: "strike",
      ask: "Remove the class action waiver.",
      suggested_language: null,
      fallback: null,
      post_signing_note: "Keep records of any fee or practice that appears to affect other tenants too.",
    },
    active: true,
  },
  {
    rule_id: "DISP_JURY_WAIVER",
    category: "dispute",
    teaser: "This lease gives up a jury, so a judge alone would decide any dispute.",
    tier: 3,
    nuclear: false,
    likelihood: 0.4,
    sev_override: 3,
    asymmetry: 1.5,
    patterns: ["P_JURY_WAIVER"],
    expr: "P_JURY_WAIVER",
    sublease_only: false,
    deviation: DEV_DISP,
    redline: {
      action: "strike",
      ask: "Remove the jury trial waiver, or make it mutual.",
      suggested_language: null,
      fallback: "Make the waiver mutual.",
      post_signing_note: PSN_KEEP_COMMS,
    },
    active: true,
  },
  {
    rule_id: "DISP_FEES_ONE_WAY",
    category: "dispute",
    teaser: "Legal costs under this lease run toward the landlord and not back to you.",
    tier: 3,
    nuclear: false,
    likelihood: 0.4,
    sev_override: 4,
    asymmetry: 1.5,
    patterns: ["P_ATTORNEY_FEES", "P_PREVAILING_PARTY"],
    expr: "P_ATTORNEY_FEES ∧ ¬P_PREVAILING_PARTY ∧ landlord-only recovery",
    sublease_only: false,
    deviation: DEV_DISP,
    redline: {
      action: "replace",
      ask: "Make the attorney's fees clause mutual by adding \"prevailing party.\"",
      suggested_language: null,
      fallback: "Strike the clause entirely.",
      post_signing_note: PSN_KEEP_COMMS,
    },
    active: true,
  },
  {
    rule_id: "DISP_VENUE_DISTANT",
    category: "dispute",
    teaser: "This lease requires any dispute to be brought somewhere other than where you live.",
    tier: 3,
    nuclear: false,
    likelihood: 0.3,
    sev_override: 3,
    asymmetry: 1.5,
    patterns: ["P_VENUE"],
    expr: "P_VENUE ∧ venue outside property's county",
    sublease_only: false,
    deviation: DEV_DISP,
    redline: {
      action: "replace",
      ask: "Set venue in the county where the property is located.",
      suggested_language: null,
      fallback: "Allow either the property's county or the county where you live at the time of the dispute.",
      post_signing_note:
        "Note where any dispute would have to be filed and what it would cost you to get there.",
    },
    active: true,
  },

  // =========================================================================
  // §3.7 Sublease-specific (only evaluated when lease_type === "sublease")
  // =========================================================================
  {
    rule_id: "SUB_MASTER_NOT_ATTACHED",
    category: "sublease_specific",
    teaser: "This sublease binds you to an agreement that has not been given to you.",
    tier: 1,
    nuclear: false,
    likelihood: 1.0,
    sev_override: 4,
    asymmetry: 1.5,
    patterns: ["P_MASTER_LEASE"],
    expr: "P_MASTER_LEASE ∧ ¬document.master_lease_attached",
    sublease_only: true,
    deviation: DEV_SUB,
    redline: {
      action: "request_disclosure",
      ask: "Ask for a copy of the master lease before signing — you are agreeing to terms you have not seen.",
      suggested_language: null,
      fallback: null,
      post_signing_note: "Ask the sublessor in writing for the master lease now and keep the request.",
    },
    active: true,
  },
  {
    rule_id: "SUB_NO_LANDLORD_CONSENT",
    category: "sublease_specific",
    teaser: "Nothing in this sublease shows the owner agreed to it.",
    tier: 1,
    nuclear: false,
    likelihood: 0.8,
    sev_override: 5,
    asymmetry: 1.5,
    patterns: [],
    expr: "no landlord/owner written-consent language",
    sublease_only: true,
    deviation: DEV_SUB,
    redline: {
      action: "request_disclosure",
      ask: "Provide the owner's written consent to this sublease before signing.",
      suggested_language: null,
      fallback:
        "Add a statement that the master lease permits subletting and that consent has been obtained, with a right to end the sublease and recover prepaid amounts if it has not.",
      post_signing_note:
        "Ask the sublessor in writing for the owner's consent and keep the reply; without it, your ability to stay depends on a contract you are not a party to.",
    },
    active: true,
  },
  {
    rule_id: "SUB_DEPOSIT_HELD_BY_SUBLESSOR",
    category: "sublease_specific",
    teaser: "Your deposit here sits with the tenant you are renting from, not the owner.",
    tier: 1,
    nuclear: false,
    likelihood: 0.8,
    sev_override: null,
    asymmetry: 1.5,
    patterns: ["P_DEPOSIT"],
    expr: "P_DEPOSIT ∧ held by sublessor, not owner",
    sublease_only: true,
    deviation: DEV_SUB,
    redline: {
      action: "replace",
      ask: "Have the deposit held by the owner or in a separate account, with the return obligation stated in writing.",
      suggested_language: null,
      fallback: "Reduce the deposit to half a month's rent.",
      post_signing_note:
        "Get a written receipt for the deposit stating who holds it and the return terms.",
    },
    active: true,
  },
  {
    rule_id: "SUB_TERM_EXCEEDS_MASTER",
    category: "sublease_specific",
    teaser: "This sublease runs past the agreement it depends on.",
    tier: 1,
    nuclear: false,
    likelihood: 0.6,
    sev_override: 5,
    asymmetry: 1.5,
    patterns: ["P_MASTER_LEASE"],
    expr: "sublease end date > master lease end date",
    sublease_only: true,
    deviation: DEV_SUB,
    redline: {
      action: "replace",
      ask: "Shorten the sublease so it ends on or before the master lease end date.",
      suggested_language: null,
      fallback: "Add a right to a full refund of prepaid rent and deposit if the master lease ends first.",
      post_signing_note:
        "Ask for the master lease end date in writing and plan for the sublease to end then.",
    },
    active: true,
  },
  {
    rule_id: "SUB_NO_DEFAULT_PROTECTION",
    category: "sublease_specific",
    teaser: "This sublease says nothing about what happens to you if the tenant above you defaults.",
    tier: 1,
    nuclear: false,
    likelihood: 0.4,
    sev_override: 5,
    asymmetry: 1.5,
    patterns: [],
    expr: "no clause protecting subtenant if sublessor defaults",
    sublease_only: true,
    deviation: DEV_SUB,
    redline: {
      action: "negotiate",
      ask: "Add that if the sublessor defaults under the master lease, you may pay rent directly to the owner and deduct it from what you owe the sublessor.",
      suggested_language: null,
      fallback:
        "Add a requirement that the sublessor notify you in writing within 3 days of any default notice from the owner.",
      post_signing_note:
        "Ask the owner or manager in writing for confirmation that the master lease is current, and keep the reply.",
    },
    active: true,
  },
] as const satisfies readonly RuleDefinition[];

export type RuleId = (typeof RULES)[number]["rule_id"];

/**
 * RULES.md §1.5 — when both fire on the same span, keep only the winner.
 *
 * Note: §1.5 lists the winner as `TERM_ACCELERATION`, but no rule by that
 * name exists in §3. The acceleration rule is `NUC_RENT_ACCELERATION`, so
 * that id is used here. Typed against `RuleId` so any future mismatch
 * between this table and §3 fails to compile.
 */
export const PRECEDENCE: readonly { winner: RuleId; suppresses: readonly RuleId[] }[] = [
  { winner: "IND_COVERS_LANDLORD_NEGLIGENCE", suppresses: ["IND_BROAD_SCOPE", "IND_ONE_WAY", "IND_DEFEND_UNCAPPED"] },
  { winner: "NUC_RENT_ACCELERATION", suppresses: ["TERM_RELET_LIABILITY", "TERM_RELET_MITIGATED"] },
  { winner: "WAIVE_HABITABILITY", suppresses: ["MAINT_AS_IS"] },
  { winner: "USE_ARREST_TERMINATION", suppresses: ["NUC_CRIME_FREE"] },
  { winner: "DEP_NONREFUNDABLE_LABELED_DEPOSIT", suppresses: ["DEP_AUTO_DEDUCTION"] },
];
