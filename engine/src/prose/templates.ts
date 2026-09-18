/**
 * prose/templates.ts — template-only prose per rule (RULES.md §7.3 fallback).
 *
 * Used when the model is unavailable, returns a malformed batch twice, or
 * trips the leak guard, and in pattern-only mode. Same copy rule as
 * everything else (SCHEMA.md §9): describe what the clause does and how it
 * compares to ordinary practice; never characterize it legally. A test
 * runs the leak guard over every string here.
 *
 * `worst_case_note` is not templated; the exposure model supplies it.
 */

import type { RuleId } from "../rules";

export interface ProseTemplate {
  /** ≤ 60 chars, second person. */
  headline: string;
  /** 1–2 sentences, second person. */
  plain_english: string;
  /** 2–3 sentences, one concrete scenario. */
  why_it_matters: string;
}

export const PROSE_TEMPLATES: Readonly<Record<RuleId, ProseTemplate>> = {
  // §3.1 Indemnity / insurance
  IND_COVERS_LANDLORD_NEGLIGENCE: {
    headline: "You cover claims even when the landlord caused them",
    plain_english: "If someone makes a claim connected to your unit, you pay for it, and the wording includes harm the landlord's own carelessness caused.",
    why_it_matters: "A visitor trips on a stair the landlord never fixed and sues. Under this clause the bill can land on you even though the landlord controlled the stair. There is no dollar limit on what that can cost.",
  },
  IND_DEFEND_UNCAPPED: {
    headline: "You pay the landlord's lawyers, with no dollar limit",
    plain_english: "If the landlord is sued over something you or your guests caused, you must pay for the lawyers who defend them, and there is no cap on the amount.",
    why_it_matters: "Defense costs start with the first invoice, before anyone decides who was actually at fault. Most leases from large landlords include this; the part worth asking for is a dollar cap.",
  },
  IND_BROAD_SCOPE: {
    headline: "You cover 'any and all' claims about the unit",
    plain_english: "You agree to cover every claim connected to the unit, not just the ones you or your guests cause.",
    why_it_matters: "A delivery driver hurt by a broken common-area door could name you. 'Any and all' sweeps in events you had no control over and no way to prevent.",
  },
  IND_ONE_WAY: {
    headline: "You cover the landlord; they do not cover you",
    plain_english: "You promise to cover the landlord's losses, but the lease contains no matching promise from the landlord to you.",
    why_it_matters: "If the landlord's contractor damages your belongings, nothing in the lease obliges the landlord to make you whole. The protection runs in one direction only.",
  },
  IND_SURVIVES_INDEFINITELY: {
    headline: "Your indemnity never expires",
    plain_english: "Your promise to cover the landlord's losses continues after you move out, with no end date.",
    why_it_matters: "A claim about something that happened during your tenancy can arrive years after you have left. Most obligations that outlive a lease carry a time limit; this one does not.",
  },
  IND_COMMON_AREAS: {
    headline: "You cover injuries in areas the landlord controls",
    plain_english: "Your indemnity extends to hallways, stairwells, parking, and lobbies, which the landlord maintains.",
    why_it_matters: "Someone slips in an icy parking lot the landlord failed to salt and sues. This clause can put that cost on you even though you had no way to fix the hazard.",
  },
  INS_ADDITIONAL_INSURED: {
    headline: "Your renter's policy must cover the landlord too",
    plain_english: "You must add the landlord to your renter's insurance so claims against them can be paid from your policy.",
    why_it_matters: "A claim the landlord could have sent to their own insurer goes to yours instead. Your premiums can rise after a claim you did not cause.",
  },
  INS_SUBROGATION_WAIVER: {
    headline: "Your insurer cannot recover from the landlord",
    plain_english: "After paying your claim, your insurance company gives up its normal ability to collect from the landlord if the landlord caused the loss.",
    why_it_matters: "A pipe the landlord ignored bursts and ruins your furniture. Your insurer pays you, cannot recover from the landlord, and your premiums go up to cover the loss.",
  },
  INS_LIMITS_EXCESSIVE: {
    headline: "You must carry unusually high insurance limits",
    plain_english: "The lease requires liability coverage well above what a standard renter's policy provides.",
    why_it_matters: "Coverage at this level can be hard to buy or cost far more than a typical policy. If you cannot obtain it, you are out of compliance from day one.",
  },
  SUB_MASTER_LEASE_INDEMNITY: {
    headline: "You cover obligations under a lease you have not seen",
    plain_english: "You promise to cover the sublessor for anything owed under the master lease, but that document has not been provided to you.",
    why_it_matters: "The master lease may contain fees, restrictions, or penalties you know nothing about. If the sublessor is charged under it, this clause passes the cost to you.",
  },

  // §3.2 Nuclear / rights waivers
  NUC_CONFESSION_JUDGMENT: {
    headline: "The landlord can get a judgment without a hearing",
    plain_english: "You agree in advance that the landlord can have a court enter a judgment against you for money claimed, without you presenting your side first.",
    why_it_matters: "A disputed charge can become a court judgment before you learn about it. A judgment can affect your credit and allow collection from wages or bank accounts.",
  },
  NUC_RENT_ACCELERATION: {
    headline: "One missed payment makes all remaining rent due",
    plain_english: "If you default, every remaining month of rent under the lease becomes due at once.",
    why_it_matters: "A late payment in month two of a twelve-month lease can turn into a demand for ten months of rent immediately. That is the full term, not one month.",
  },
  NUC_SELF_HELP_EVICTION: {
    headline: "The landlord can lock you out or remove your things",
    plain_english: "You agree the landlord may change the locks, take possession, or remove your belongings without going through a court process.",
    why_it_matters: "A disagreement over a charge can end with you locked out and your belongings moved. Ordinary residential leases route removal through a court, which gives you notice and a chance to respond.",
  },
  NUC_WAIVE_NOTICE_CURE: {
    headline: "You give up notice and the chance to fix a problem",
    plain_english: "You waive the notice and the fix-it period that normally come before the landlord can act on a default.",
    why_it_matters: "A payment that arrives a day late can be treated as a default with no warning and no window to catch up. The usual buffer between a mistake and a consequence is gone.",
  },
  WAIVE_HABITABILITY: {
    headline: "You give up the landlord's duty to keep the unit livable",
    plain_english: "You waive the expectation that the landlord keeps the unit in livable condition.",
    why_it_matters: "If the heat fails in winter or the plumbing backs up, this clause says the landlord has not promised to fix it. You could be paying full rent for an unlivable unit.",
  },
  NUC_PROPERTY_LIEN: {
    headline: "The landlord claims a lien on your belongings",
    plain_english: "The landlord takes a security interest in your personal property as backing for what you owe.",
    why_it_matters: "If a dispute over money arises, the landlord can claim your furniture, electronics, or other belongings as collateral. Claiming a tenant's possessions is far outside ordinary residential practice.",
  },
  NUC_UNILATERAL_MOD: {
    headline: "The landlord can change the terms on their own",
    plain_english: "The landlord can modify the rules, terms, or fees during the lease without your agreement.",
    why_it_matters: "A new parking fee or a stricter guest rule can appear mid-lease with only a posted notice. The terms you signed are not the terms you are guaranteed.",
  },
  NUC_CRIME_FREE: {
    headline: "A crime-free addendum is part of your lease",
    plain_english: "Criminal activity by you, your household, or your guests on the property is grounds for ending the lease.",
    why_it_matters: "These addenda are common and usually only matter if something serious happens. What to check is the trigger: a conviction is ordinary, while an arrest or a police visit alone is not.",
  },
  USE_ARREST_TERMINATION: {
    headline: "An arrest or police contact can end your lease",
    plain_english: "The landlord can terminate the lease based on an arrest or police contact, without a conviction.",
    why_it_matters: "Calling the police about a neighbor, or being questioned about something you did not do, can count as a trigger. The clause reacts to contact, not to guilt.",
  },
  RIGHTS_ESTOPPEL: {
    headline: "You must sign statements about the lease on request",
    plain_english: "When asked, you must sign a certificate confirming the lease terms and status, usually for a lender or buyer.",
    why_it_matters: "If the certificate contains an error, such as the wrong deposit amount, signing it can lock that error in. Short response deadlines make careful review harder.",
  },
  RIGHTS_SUBORDINATION: {
    headline: "A foreclosure could end your tenancy",
    plain_english: "Your lease ranks below any mortgage on the property, and nothing promises that a new owner after foreclosure will honor it.",
    why_it_matters: "If the landlord defaults on the mortgage, the lender or a buyer at foreclosure may not be bound by your lease. A non-disturbance promise would fix that; this lease has none.",
  },
  RIGHTS_VAGUE_NUISANCE: {
    headline: "The landlord alone decides what counts as a nuisance",
    plain_english: "The landlord can terminate for conduct they consider objectionable, judged by their sole discretion.",
    why_it_matters: "A single noise complaint from a neighbor could be enough, and there is no defined standard to argue against. Termination triggers are normally spelled out; this one is whatever the landlord says it is.",
  },

  // §3.3 Termination, renewal, holdover
  TERM_RELET_LIABILITY: {
    headline: "You owe rent until someone else moves in",
    plain_english: "If you leave early, you keep paying rent until a new tenant takes over, and the landlord has not promised to look for one.",
    why_it_matters: "A job move in month four could mean eight more months of rent with no cap. Without a duty to re-rent, the landlord has little reason to fill the unit quickly.",
  },
  TERM_RELET_MITIGATED: {
    headline: "You owe rent until the unit is re-rented",
    plain_english: "If you leave before the lease ends, you keep paying rent until a new resident moves in, and then your obligation stops.",
    why_it_matters: "A unit that sits empty for two months costs you two months of rent on top of your new home. This is the usual arrangement, so the thing to pin down is how hard the landlord will work to fill it.",
  },
  TERM_LIQUIDATED_EXCESSIVE: {
    headline: "The early-exit fee is more than two months' rent",
    plain_english: "Leaving early costs a fixed fee that is larger than the two-month buyout most leases use.",
    why_it_matters: "The fee applies no matter how quickly the unit is re-rented. If you need to leave for a job or a family emergency, this is the price, and it does not shrink.",
  },
  TERM_LIQUIDATED_STANDARD: {
    headline: "Leaving early costs a fixed fee",
    plain_english: "If you end the lease early, you pay a set fee instead of the remaining rent.",
    why_it_matters: "A defined buyout is common and gives you a known exit price. Confirm it is your only obligation so you are not charged the fee and continuing rent.",
  },
  TERM_NO_EXIT_RIGHT: {
    headline: "There is no way to leave early",
    plain_english: "The lease gives you no option to end it before the term is up, for any reason.",
    why_it_matters: "A job relocation or a health event leaves you paying for a unit you cannot use. Most leases of a year or more offer a buyout or a defined exit.",
  },
  TERM_HOLDOVER_PENALTY: {
    headline: "Staying past the end date costs far more than rent",
    plain_english: "If you stay even briefly after the lease ends, rent jumps to a much higher rate.",
    why_it_matters: "A move-out delayed a week by a late moving truck can cost more than a normal month. The premium applies from the first day past the end date.",
  },
  RENEW_AUTO_WITH_WINDOW: {
    headline: "Miss the notice deadline and you are locked in again",
    plain_english: "The lease renews on its own unless you give notice well before it ends.",
    why_it_matters: "The deadline falls weeks before the move-out date, when most people have not started planning. Missing it commits you to another full term of rent.",
  },
  RENEW_AUTO_NO_EXIT: {
    headline: "The lease renews on its own with no way for you to stop it",
    plain_english: "The lease renews automatically, and nothing gives you a way to end it or decline the renewal.",
    why_it_matters: "You could be committed to a new full term without ever agreeing to it. Ordinary leases either convert to month-to-month or give both sides a way to give notice.",
  },
  RENEW_NOTICE_ASYMMETRIC: {
    headline: "You must give more notice than the landlord does",
    plain_english: "Your notice window to leave is longer than the landlord's window to end or change the tenancy.",
    why_it_matters: "The landlord can decide late while you must decide early. If plans change inside your longer window, you are on the hook for another period.",
  },

  // §3.4 Deposit
  DEP_NO_RETURN_DEADLINE: {
    headline: "No deadline for returning your deposit",
    plain_english: "The lease does not say when the landlord must return your deposit after you move out.",
    why_it_matters: "Without a date, there is no clear point at which a slow return becomes a broken promise. Most leases state a deadline; this one leaves it open.",
  },
  DEP_NONREFUNDABLE_LABELED_DEPOSIT: {
    headline: "Your 'deposit' is not coming back",
    plain_english: "The lease calls the money a deposit but says it will not be refunded.",
    why_it_matters: "A deposit normally returns to you when you leave the unit in good condition. Labeling a non-refundable charge as a deposit means you should treat it as a fee from day one.",
  },
  DEP_AUTO_DEDUCTION: {
    headline: "Cleaning or painting is deducted no matter what",
    plain_english: "Set charges for things like carpet cleaning or repainting come out of your deposit regardless of the unit's condition.",
    why_it_matters: "You can leave the unit spotless and still lose part of the deposit. Most leases deduct only for actual damage beyond normal wear.",
  },
  DEP_NO_ITEMIZATION: {
    headline: "No itemized list of deposit deductions",
    plain_english: "The lease does not require the landlord to list what was deducted from your deposit and why.",
    why_it_matters: "A single line saying 'cleaning and repairs' can absorb the whole deposit with nothing to check it against. Itemization is what makes a deduction disputable.",
  },
  DEP_NORMAL_WEAR_CHARGED: {
    headline: "Normal wear can be charged against your deposit",
    plain_english: "The lease lets the landlord deduct for ordinary wear and tear, not just damage.",
    why_it_matters: "Faded paint and worn carpet after a year of normal living could cost you part of the deposit. Most leases exclude ordinary wear from deductions.",
  },

  // §3.5 Fees and rent
  FEE_LATE_DAILY_COMPOUND: {
    headline: "Late fees grow every day",
    plain_english: "A late payment triggers a charge that increases each day until you pay.",
    why_it_matters: "A payment delayed two weeks by a bank error can cost more than a flat fee would. Daily fees add up faster than most people expect.",
  },
  FEE_NO_GRACE_PERIOD: {
    headline: "No grace period before late fees",
    plain_english: "A late fee applies the moment rent is past due, with no buffer of days.",
    why_it_matters: "A transfer that lands one day late costs a fee. Most leases allow a few days for payments to clear.",
  },
  FEE_JUNK_RECURRING: {
    headline: "Extra monthly fees on top of rent",
    plain_english: "The lease adds recurring charges such as administrative, amenity, or technology fees to your monthly cost.",
    why_it_matters: "The rent you compared against other listings is not what you will pay. Over a year the extras can add up to a meaningful fraction of a month's rent.",
  },
  FEE_RUBS_ALLOCATION: {
    headline: "You pay a share of the building's utility bill",
    plain_english: "Instead of paying for your own use, you are billed a formula-based share of the whole building's utilities.",
    why_it_matters: "A neighbor's leaking toilet or heavy usage raises your bill, and you cannot see the meter. The formula and the total are set by the landlord.",
  },
  RENT_MIDTERM_INCREASE: {
    headline: "Rent can go up during the lease",
    plain_english: "The lease allows a rent increase before the term ends.",
    why_it_matters: "The number you budgeted for is not fixed for the full term. An increase partway through changes the deal you signed.",
  },
  RENT_PAYMENT_METHOD_FEE: {
    headline: "The only way to pay rent has a fee",
    plain_english: "Every accepted payment method carries a charge, so the fee is part of the rent.",
    why_it_matters: "A few dollars per month across a year is real money, and you cannot route around it. Most leases offer at least one fee-free way to pay.",
  },

  // §3.6 Liability, maintenance, use, entry, dispute
  LIAB_JOINT_SEVERAL: {
    headline: "You are on the hook for your roommates' rent",
    plain_english: "Each tenant is responsible for the entire rent, not just their share.",
    why_it_matters: "If a roommate stops paying or moves out, the landlord can collect the full amount from you. Your risk is the whole rent, not your portion.",
  },
  LIAB_GUARANTY_UNLIMITED: {
    headline: "The guarantor's promise has no limit",
    plain_english: "Whoever guarantees your lease is liable for everything owed, with no dollar cap and no end date.",
    why_it_matters: "The guaranty can extend to renewals and fees the guarantor never saw. A parent who signed for one year may still be liable years later.",
  },
  MAINT_SHIFT_MAJOR_SYSTEMS: {
    headline: "You pay to fix the building's own systems",
    plain_english: "You are responsible for repairing heating, cooling, plumbing, or appliances, which the landlord normally maintains.",
    why_it_matters: "A failed water heater or furnace can cost thousands. These systems fail from age, not tenant misuse, and this clause puts that bill on you.",
  },
  MAINT_THRESHOLD_TENANT_PAYS: {
    headline: "You pay for every repair under a set amount",
    plain_english: "Repairs below a stated dollar figure come out of your pocket, regardless of cause.",
    why_it_matters: "Several small repairs in a year add up quickly, and each one is under the threshold. Ordinary leases limit tenant repair costs to damage the tenant caused.",
  },
  MAINT_AS_IS: {
    headline: "You accept the unit in whatever condition it is in",
    plain_english: "You take the unit 'as is', with no promise from the landlord about its condition.",
    why_it_matters: "A problem you find after moving in, like a broken appliance or a leak, becomes yours to live with. Most leases state the landlord's maintenance duties rather than disclaim them.",
  },
  MAINT_ALTERATION_RESTORE: {
    headline: "You must undo every change when you leave",
    plain_english: "Any alteration, even one the landlord approved, must be removed and the unit restored at move-out.",
    why_it_matters: "Shelves or a mounted TV bracket can mean patching and repainting at your cost. The requirement applies even when the landlord said yes at the time.",
  },
  USE_SUBLET_ABSOLUTE_BAN: {
    headline: "No subletting, no matter what",
    plain_english: "You cannot sublet or hand off the lease to anyone, and there is no consent process to ask.",
    why_it_matters: "If you need to leave early, a replacement tenant is the usual way out. This clause removes that option entirely.",
  },
  USE_SUBLET_SOLE_DISCRETION: {
    headline: "Sublet approval can be refused for any reason",
    plain_english: "You may sublet only with the landlord's consent, and the landlord can withhold it at their sole discretion.",
    why_it_matters: "A qualified replacement can be refused without explanation. The option exists on paper but depends entirely on the landlord's mood.",
  },
  USE_GUEST_BECOMES_OCCUPANT: {
    headline: "A guest becomes a lease problem after only a few nights",
    plain_english: "Guests who stay more than a short number of nights count as unauthorized occupants.",
    why_it_matters: "A partner staying over most of a week or a relative visiting for ten days can put you in breach. Most leases allow around two weeks.",
  },
  USE_GUEST_FEE: {
    headline: "You pay a fee for having a guest stay",
    plain_english: "Beyond the allowed number of nights, you are charged a fee for each night a guest stays.",
    why_it_matters: "A parent visiting for a week or a partner staying over regularly turns into a bill. Most leases set a limit on how long guests may stay; charging by the night on top of that is unusual.",
  },
  ENTRY_NO_NOTICE: {
    headline: "The landlord can enter at any time without notice",
    plain_english: "The landlord can come into your unit whenever they choose, with no advance warning.",
    why_it_matters: "Someone can be in your home while you are at work or asleep. Most leases require notice, often 24 hours, except in an emergency.",
  },
  ENTRY_SHOWING_UNRESTRICTED: {
    headline: "Showings to prospective tenants with no notice",
    plain_english: "The landlord can bring prospective tenants or buyers through your unit without a notice period.",
    why_it_matters: "Showings can happen at dinner time or on a weekend morning with no warning. A notice period and a time window are what keep showings predictable.",
  },
  DISP_ARBITRATION_MANDATORY: {
    headline: "Disputes go to arbitration, not court",
    plain_english: "Any dispute must be decided by a private arbitrator rather than in court.",
    why_it_matters: "Arbitration has its own fees and no jury, and the outcome is hard to appeal. A dispute over a deposit could cost more to arbitrate than the deposit is worth.",
  },
  DISP_CLASS_WAIVER: {
    headline: "You cannot join other tenants in a group claim",
    plain_english: "You give up the ability to bring or join a class action with other tenants.",
    why_it_matters: "A fee charged to every tenant in the building is small for each person and only worth challenging as a group. This clause requires you to go it alone.",
  },
  DISP_JURY_WAIVER: {
    headline: "You give up a jury trial",
    plain_english: "Any court case about the lease is decided by a judge alone, not a jury.",
    why_it_matters: "A jury is one of the tools a tenant has in a dispute with a landlord. Giving it up in advance changes how any future case would be decided.",
  },
  DISP_FEES_ONE_WAY: {
    headline: "You pay the landlord's legal fees, but not the reverse",
    plain_english: "If there is a dispute, you cover the landlord's attorney's fees, but the landlord never covers yours, even when you win.",
    why_it_matters: "A dispute you win can still cost you money, and one you lose costs double. A mutual 'prevailing party' clause is the ordinary form.",
  },
  DISP_VENUE_DISTANT: {
    headline: "Disputes must be filed somewhere else",
    plain_english: "Any court case must be brought in a location the lease chooses, which may be far from the property.",
    why_it_matters: "Defending a claim can mean travel and time off work before the case even starts. Distance alone can make a small dispute not worth pursuing.",
  },

  // §3.7 Sublease-specific
  SUB_MASTER_NOT_ATTACHED: {
    headline: "You are bound by a master lease you have not seen",
    plain_english: "The sublease makes you follow the master lease, but that document is not attached.",
    why_it_matters: "The master lease may ban pets, limit guests, or impose fees you know nothing about. Agreeing to follow it blind means agreeing to terms you cannot read.",
  },
  SUB_NO_LANDLORD_CONSENT: {
    headline: "No sign the owner agreed to this sublease",
    plain_english: "Nothing in the sublease shows that the building owner consented to it.",
    why_it_matters: "If the master lease forbids subletting, the owner may be able to end your tenancy regardless of what the sublessor promised you.",
  },
  SUB_DEPOSIT_HELD_BY_SUBLESSOR: {
    headline: "Your deposit is held by the sublessor, not the owner",
    plain_english: "The person you are subletting from keeps your deposit personally.",
    why_it_matters: "If the sublessor moves away, runs short of money, or disputes the condition, your deposit depends on them alone. There is no building owner behind it.",
  },
  SUB_TERM_EXCEEDS_MASTER: {
    headline: "Your sublease outlasts the master lease",
    plain_english: "The sublease ends after the master lease does, so the sublessor cannot deliver the full term.",
    why_it_matters: "When the master lease ends, the sublessor's right to the unit ends with it, and so does yours. Rent or deposit paid for the extra months is at risk.",
  },
  SUB_NO_DEFAULT_PROTECTION: {
    headline: "If the sublessor defaults, you have no protection",
    plain_english: "Nothing in the sublease says what happens to you if the sublessor stops paying the owner.",
    why_it_matters: "You could pay the sublessor every month and still face removal because the owner never received the rent. A direct-payment option is the usual safeguard.",
  },
};
