/**
 * lib/checkout.ts — paying for a report.
 *
 * Nothing about the payment happens in the browser: no card fields, no
 * amount this page could get wrong, nothing to leak. The server creates a
 * hosted Stripe page and we go there.
 *
 * The part worth being careful about is what happens after. Stripe sends the
 * reader back to the report, but the redirect grants nothing — the webhook
 * does, and it can land a moment later. So the page polls, and when polling
 * runs out it must never say the payment failed: the money may well have
 * been taken, and the report unlocks at the same link whenever the
 * confirmation arrives.
 */

/** How often to ask whether the payment has landed, and when to stop asking. */
export const POLL_MS = 1500;
export const POLL_GIVE_UP_MS = 90_000;

export const WAITING = {
  head: "Thank you. Unlocking your report…",
  sub: "This usually takes a few seconds. You don't need to do anything.",
};

/** Said when the webhook is slow. Note what it does not say. */
export const SLOW = {
  head: "This is taking longer than usual.",
  sub: "Your payment is safe. This page unlocks at this same link as soon as the confirmation reaches us, so you can leave it open or come back to it later.",
};

export const COULD_NOT_START = "We couldn't start the payment. Nothing was charged.";
export const COULD_NOT_REACH = "We couldn't reach the payment page. Nothing was charged. Check your internet connection and try again.";

export type CheckoutOutcome =
  /** Go to Stripe. */
  | { kind: "redirect"; url: string }
  /** Paid already, from another tab or another device. */
  | { kind: "already_paid" }
  | { kind: "failed"; note: string };

/** Ask the server for a hosted payment page for one analysis. */
export async function startCheckout(analysisId: string, plan: string, fetchImpl: typeof fetch = fetch): Promise<CheckoutOutcome> {
  try {
    const res = await fetchImpl("/api/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ analysis_id: analysisId, plan }),
    });
    const body = (await res.json()) as { url?: string; already_paid?: boolean; error?: { message?: string; hint?: string } };
    if (res.ok && body.url) return { kind: "redirect", url: body.url };
    if (res.ok && body.already_paid) return { kind: "already_paid" };
    return { kind: "failed", note: body.error?.hint ?? body.error?.message ?? COULD_NOT_START };
  } catch {
    return { kind: "failed", note: COULD_NOT_REACH };
  }
}

/**
 * Spend one of the reports already bought.
 *
 * Deliberate, because it uses something up. A subscriber never sees this:
 * opening a report is enough.
 */
export async function useCredit(analysisId: string, fetchImpl: typeof fetch = fetch): Promise<{ unlocked: boolean; note?: string }> {
  try {
    const res = await fetchImpl("/api/unlock", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ analysis_id: analysisId }),
    });
    const body = (await res.json()) as { unlocked?: boolean; error?: { message?: string; hint?: string } };
    if (res.ok && body.unlocked) return { unlocked: true };
    return { unlocked: false, note: body.error?.hint ?? body.error?.message ?? COULD_NOT_START };
  } catch {
    return { unlocked: false, note: COULD_NOT_REACH };
  }
}

/** Has the webhook granted this report yet? Network trouble is not an answer. */
export async function isPaid(analysisId: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchImpl(`/api/entitlement/${encodeURIComponent(analysisId)}`, {
      headers: { accept: "application/json" },
      cache: "no-store",
    });
    const body = (await res.json()) as { paid?: boolean };
    return body?.paid === true;
  } catch {
    return false;
  }
}

/** One report left reads better than "1". */
export const reportsLeftLine = (n: number): string => (n === 1 ? "You have one report left." : `You have ${n} reports left.`);
