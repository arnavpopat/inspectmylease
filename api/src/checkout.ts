/**
 * checkout.ts — the Stripe boundary.
 *
 * Everything the rest of the app knows about Stripe goes through
 * `CheckoutClient`. That keeps two things true: the tests never touch the
 * network, and the server starts and serves reports with no Stripe keys
 * configured at all (it just cannot sell anything).
 *
 * Checkout is the hosted page, not Elements. The hosted page brings Apple
 * Pay and Google Pay with it, which for someone paying on a phone matters
 * more than matching our fonts.
 */

import Stripe from "stripe";
import { absoluteUrl } from "../../lib/origin";
import { PLANS, isPlanId, type PlanId } from "../../lib/pricing";

/** The part of a Stripe event this app acts on. */
export interface CheckoutEvent {
  id: string;
  type: string;
  /** Present on checkout.session.completed. */
  session: {
    id: string;
    /** "paid" | "unpaid" | "no_payment_required" */
    payment_status: string;
    amount_total: number | null;
    currency: string | null;
    /** What we put there when we created the session. */
    analysis_id: string | null;
    /** Which of the three plans was bought. */
    plan: PlanId | null;
    /**
     * Who paid, as Stripe collected it. This is how a pack or a
     * subscription finds an account: there is nowhere else to keep what
     * was bought, so paying creates one.
     */
    email: string | null;
    /** Present when the plan was the monthly one. */
    subscription_id: string | null;
  } | null;
  /** Present on customer.subscription.* events. */
  subscription: {
    id: string;
    status: string;
    /** ISO, when the paid-up period runs out. */
    current_period_end: string;
  } | null;
}

export interface CreateSessionInput {
  /** The report being read, if there is one. Unlocked as soon as this pays. */
  analysis_id: string | null;
  plan: PlanId;
  success_url: string;
  cancel_url: string;
  /** Prefills Stripe's email field for someone already signed in. */
  customer_email?: string;
}

export interface CheckoutClient {
  /** Creates a hosted Checkout session and returns where to send the reader. */
  createSession(input: CreateSessionInput): Promise<{ id: string; url: string }>;
  /**
   * Verifies the signature over the exact bytes Stripe sent and returns the
   * event. Throws if the signature does not check out — an unverified body
   * is an anonymous POST, and must never grant anything.
   */
  constructEvent(payload: string, signature: string): CheckoutEvent;
}

/**
 * The success and cancel URLs, both built from lib/origin.
 *
 * With a report, they return to it. Without one — someone subscribing from
 * nowhere in particular — they return to the list of reports.
 */
export const successUrl = (analysisId: string | null): string =>
  analysisId === null ? `${absoluteUrl("/account")}?paid=1` : `${absoluteUrl(`/r/${analysisId}`)}?paid=1`;
export const cancelUrl = (analysisId: string | null): string => absoluteUrl(analysisId === null ? "/" : `/r/${analysisId}`);

/** Normalizes a Stripe event into the few fields this app reads. */
export function toCheckoutEvent(event: Stripe.Event): CheckoutEvent {
  if (event.type === "checkout.session.completed") {
    const s = event.data.object as Stripe.Checkout.Session;
    const plan = s.metadata?.["plan"];
    return {
      id: event.id,
      type: event.type,
      subscription: null,
      session: {
        id: s.id,
        payment_status: s.payment_status,
        amount_total: s.amount_total,
        currency: s.currency,
        // client_reference_id is the fallback: metadata is easy to drop when
        // editing a session, and losing the id would strand a real payment.
        analysis_id: s.metadata?.["analysis_id"] ?? s.client_reference_id ?? null,
        plan: isPlanId(plan) ? plan : null,
        email: s.customer_details?.email ?? s.customer_email ?? null,
        subscription_id: typeof s.subscription === "string" ? s.subscription : (s.subscription?.id ?? null),
      },
    };
  }

  if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted" || event.type === "customer.subscription.created") {
    const sub = event.data.object as Stripe.Subscription;
    return {
      id: event.id,
      type: event.type,
      session: null,
      subscription: { id: sub.id, status: sub.status, current_period_end: periodEnd(sub) },
    };
  }

  return { id: event.id, type: event.type, session: null, subscription: null };
}

/**
 * When the paid-up period runs out.
 *
 * Stripe moved this off the subscription and onto its items, so read the
 * items first and fall back to the older field. Missing it entirely would
 * silently expire somebody's paid month, so an absent value becomes the
 * epoch and the subscription reads as lapsed rather than as endless.
 */
function periodEnd(sub: Stripe.Subscription): string {
  const fromItem = sub.items?.data?.[0]?.current_period_end;
  const legacy = (sub as unknown as { current_period_end?: number }).current_period_end;
  const seconds = fromItem ?? legacy;
  return new Date((seconds ?? 0) * 1000).toISOString();
}

export interface StripeCheckoutOptions {
  secretKey: string;
  webhookSecret: string;
}

export function createStripeCheckout(opts: StripeCheckoutOptions): CheckoutClient {
  const stripe = new Stripe(opts.secretKey);
  return {
    async createSession(input: CreateSessionInput): Promise<{ id: string; url: string }> {
      const plan = PLANS[input.plan];
      const recurring = plan.kind === "subscription" ? ({ recurring: { interval: "month" as const } } as const) : {};
      const session = await stripe.checkout.sessions.create({
        mode: plan.kind,
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: plan.currency,
              unit_amount: plan.price_cents,
              ...recurring,
              product_data: { name: plan.name, description: plan.blurb },
            },
          },
        ],
        // The webhook reads both of these. `plan` decides what was bought;
        // `analysis_id` says which report to unlock straight away, and is
        // absent when someone subscribes from nowhere in particular.
        metadata: { plan: plan.id, ...(input.analysis_id !== null ? { analysis_id: input.analysis_id } : {}) },
        ...(input.analysis_id !== null ? { client_reference_id: input.analysis_id } : {}),
        // A pack or a subscription has to belong to somebody, so Stripe
        // collects the address when we do not already have one.
        ...(input.customer_email !== undefined ? { customer_email: input.customer_email } : {}),
        success_url: input.success_url,
        cancel_url: input.cancel_url,
      });
      if (session.url === null) throw new Error("Stripe returned a session with no URL to send the reader to.");
      return { id: session.id, url: session.url };
    },
    constructEvent(payload: string, signature: string): CheckoutEvent {
      return toCheckoutEvent(stripe.webhooks.constructEvent(payload, signature, opts.webhookSecret));
    },
  };
}
