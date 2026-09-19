/**
 * lib/pricing.ts — what we sell, in one place.
 *
 * Three ways to pay, and they are not the same shape:
 *
 *   single     one report, one payment. No account needed: the report's own
 *              link is the receipt, and it works forever.
 *   pack       five reports. The other four have to live somewhere, and the
 *              only somewhere we have is an account.
 *   unlimited  a month of them. A subscription is a relationship, so it
 *              needs an account too.
 *
 * That split is the important thing on this page. Buying `single` changes
 * nothing about how the product works. Buying either of the others creates
 * an account, because there is nowhere else to keep what was bought.
 *
 * Any report that has actually been unlocked stays unlocked forever, even
 * after a subscription ends. What lapses is the ability to unlock more.
 */

export const REPORT_CURRENCY = "usd";

/**
 * `pack` rather than a name with the count in it: the count has already
 * changed once, and a plan id outlives its price list — it ends up in Stripe
 * metadata and in stored entitlements, where renaming it later is a
 * migration rather than an edit.
 */
export type PlanId = "single" | "pack" | "unlimited";

export interface Plan {
  id: PlanId;
  /** What the reader sees this called. */
  name: string;
  price_cents: number;
  currency: string;
  /** How Stripe charges it: once, or every month. */
  kind: "payment" | "subscription";
  /**
   * How many reports it unlocks, or null for no limit. One of these is
   * spent immediately on the report the reader is looking at.
   */
  reports: number | null;
  /** Whether buying it creates an account, because it has to. */
  needs_account: boolean;
  /** One line under the name. */
  blurb: string;
}

export const PLANS: Record<PlanId, Plan> = {
  single: {
    id: "single",
    name: "This report",
    price_cents: 699,
    currency: REPORT_CURRENCY,
    kind: "payment",
    reports: 1,
    needs_account: true,
    blurb: "One lease, read in full.",
  },
  pack: {
    id: "pack",
    name: "Five reports",
    price_cents: 999,
    currency: REPORT_CURRENCY,
    kind: "payment",
    reports: 5,
    needs_account: true,
    blurb: "This one and four more, whenever you need them. They don't expire.",
  },
  unlimited: {
    id: "unlimited",
    name: "A month of reports",
    price_cents: 1499,
    currency: REPORT_CURRENCY,
    kind: "subscription",
    reports: null,
    needs_account: true,
    blurb: "Every lease you check this month. Cancel any time.",
  },
};

export const PLAN_ORDER: readonly PlanId[] = ["single", "pack", "unlimited"];

export const isPlanId = (v: unknown): v is PlanId => typeof v === "string" && v in PLANS;

/** The plan someone gets if they just press the main button. */
export const DEFAULT_PLAN: PlanId = "single";

/**
 * The price of one report on its own.
 *
 * Kept as a named export because it is the number quoted before anyone has
 * chosen anything: on the upload page, and in the metadata of every
 * response.
 */
export const REPORT_PRICE_CENTS = PLANS.single.price_cents;

/** "$7.99" — for display, never for arithmetic. */
export function formatPrice(cents: number = REPORT_PRICE_CENTS): string {
  return `$${(cents / 100).toFixed(2)}`;
}

/** What unlocking buys, whichever plan pays for it. */
export const UNLOCK_BULLETS: readonly string[] = [
  "Every clause we flagged, not just the first few",
  "The exact wording from your lease, with the part that matters quoted",
  "What each clause means for you in plain English",
  "What to ask the landlord to change, written so you can send it",
  "A printable report and an email you can forward",
];

/** How many reports a plan adds to an account, beyond the one being read. */
export function creditsFor(plan: Plan, spentOnThisReport: boolean): number {
  if (plan.reports === null) return 0; // unlimited keeps no balance
  return Math.max(0, plan.reports - (spentOnThisReport ? 1 : 0));
}
