/**
 * entitlements.ts — who has paid for which report.
 *
 * Two rules shape everything here.
 *
 * **An entitlement is keyed to an analysis, not to a person.** There are no
 * accounts. Someone pays for one report and that report is unlocked at
 * `/r/{id}` from then on, for anyone holding the link, with no session and
 * no sign-in. The link is the receipt.
 *
 * **Only the webhook writes one.** The browser's return from Stripe proves
 * nothing: it is a URL a person can type. `checkout.session.completed`,
 * delivered server to server and signature-checked, is the only thing that
 * grants access. That also means a reader who closes the tab before Stripe
 * redirects them still gets what they paid for.
 *
 * Stripe delivers events at least once, so the same event can arrive twice.
 * `markEventSeen` is the guard: it records `event.id` and says whether this
 * is the first time, and a handler that gets `false` does nothing further.
 *
 * Two things sit alongside entitlements, and both are keyed to an account
 * rather than to a report, because they have to be:
 *
 *   credits        what is left of a three-report purchase
 *   subscriptions  a month of unlimited reports
 *
 * Neither of them gates anything directly. They are the two ways an
 * entitlement gets created, and an entitlement is what unlocks a report.
 * That is deliberate: a report someone actually opened stays open forever,
 * including after the subscription that opened it has lapsed.
 */

export interface Entitlement {
  analysis_id: string;
  /** When the webhook granted it. */
  granted_at: string;
  /** The Checkout session that paid for it, for reconciling against Stripe. */
  stripe_session_id: string;
  amount_cents: number;
  currency: string;
}

/** What is left of a multi-report purchase, for one account. */
export interface CreditBalance {
  user_id: string;
  remaining: number;
  updated_at: string;
}

/** A month of unlimited reports. Only "active" grants anything. */
export interface Subscription {
  user_id: string;
  stripe_subscription_id: string;
  /** Stripe's own status string; `isActiveSubscription` decides what counts. */
  status: string;
  current_period_end: string;
  updated_at: string;
}

/**
 * Whether a subscription entitles someone to unlock a report right now.
 *
 * `trialing` counts. `past_due` does not: Stripe is still retrying the
 * card, and the honest thing is to stop granting new reports while keeping
 * every report already unlocked.
 */
export function isActiveSubscription(s: Subscription | null, now: string): boolean {
  if (s === null) return false;
  if (s.status !== "active" && s.status !== "trialing") return false;
  return s.current_period_end > now;
}

export interface EntitlementStore {
  /**
   * Records payment for one analysis. Granting twice for the same analysis
   * is not an error and does not change what is already there: a second
   * payment for the same report should not overwrite the first one's record.
   */
  grant(e: Entitlement): Promise<void>;
  get(analysis_id: string): Promise<Entitlement | null>;
  isPaid(analysis_id: string): Promise<boolean>;
  /**
   * Records that a Stripe event was handled.
   *
   * Returns true the first time and false every time after, so a redelivery
   * is detected before any work is done rather than after.
   */
  markEventSeen(event_id: string, type: string, seen_at: string): Promise<boolean>;

  /** Adds reports to an account's balance. */
  addCredits(user_id: string, count: number, at: string): Promise<void>;
  credits(user_id: string): Promise<number>;
  /**
   * Spends one report from the balance.
   *
   * Returns false when there was nothing to spend. Decrementing and
   * checking are one operation, so two tabs cannot spend the same last
   * credit twice.
   */
  spendCredit(user_id: string, at: string): Promise<boolean>;

  putSubscription(s: Subscription): Promise<void>;
  subscription(user_id: string): Promise<Subscription | null>;
  subscriptionByStripeId(stripe_subscription_id: string): Promise<Subscription | null>;
}

/** In-memory, for tests and for a deployment with no database. */
export class MemoryEntitlements implements EntitlementStore {
  readonly granted = new Map<string, Entitlement>();
  readonly events = new Map<string, string>();
  readonly balances = new Map<string, CreditBalance>();
  readonly subscriptions = new Map<string, Subscription>();

  async grant(e: Entitlement): Promise<void> {
    if (!this.granted.has(e.analysis_id)) this.granted.set(e.analysis_id, e);
  }
  async get(analysis_id: string): Promise<Entitlement | null> {
    return this.granted.get(analysis_id) ?? null;
  }
  async isPaid(analysis_id: string): Promise<boolean> {
    return this.granted.has(analysis_id);
  }
  async markEventSeen(event_id: string, type: string, seen_at: string): Promise<boolean> {
    if (this.events.has(event_id)) return false;
    this.events.set(event_id, `${type} ${seen_at}`);
    return true;
  }

  async addCredits(user_id: string, count: number, at: string): Promise<void> {
    if (count <= 0) return;
    const current = this.balances.get(user_id)?.remaining ?? 0;
    this.balances.set(user_id, { user_id, remaining: current + count, updated_at: at });
  }
  async credits(user_id: string): Promise<number> {
    return this.balances.get(user_id)?.remaining ?? 0;
  }
  async spendCredit(user_id: string, at: string): Promise<boolean> {
    const current = this.balances.get(user_id)?.remaining ?? 0;
    if (current <= 0) return false;
    this.balances.set(user_id, { user_id, remaining: current - 1, updated_at: at });
    return true;
  }

  async putSubscription(s: Subscription): Promise<void> {
    this.subscriptions.set(s.user_id, { ...s });
  }
  async subscription(user_id: string): Promise<Subscription | null> {
    return this.subscriptions.get(user_id) ?? null;
  }
  async subscriptionByStripeId(id: string): Promise<Subscription | null> {
    for (const s of this.subscriptions.values()) if (s.stripe_subscription_id === id) return s;
    return null;
  }
}
