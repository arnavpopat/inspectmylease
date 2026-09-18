/**
 * Paying, and what is said when it does not go smoothly.
 *
 * The rule these tests exist to hold: never tell someone a payment failed
 * unless we know nothing was charged. "Nothing was charged" appears only on
 * the paths where the request never reached Stripe. When the webhook is
 * merely slow, the money may well be gone, and the copy has to say so.
 */
import { describe, expect, it, vi } from "vitest";
import { COULD_NOT_REACH, COULD_NOT_START, SLOW, isPaid, reportsLeftLine, startCheckout, useCredit } from "./checkout";

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("starting a payment", () => {
  it("hands back the hosted page to go to", async () => {
    const f = vi.fn().mockResolvedValue(json({ url: "https://checkout.stripe.com/c/pay/abc" }));
    await expect(startCheckout("a1", "single", f as never)).resolves.toEqual({ kind: "redirect", url: "https://checkout.stripe.com/c/pay/abc" });
    const body = JSON.parse((f.mock.calls[0]![1] as RequestInit).body as string) as Record<string, string>;
    expect(body).toEqual({ analysis_id: "a1", plan: "single" });
  });

  it("notices a report already paid for in another tab", async () => {
    const f = vi.fn().mockResolvedValue(json({ already_paid: true }));
    await expect(startCheckout("a1", "single", f as never)).resolves.toEqual({ kind: "already_paid" });
  });

  it("prefers the server's hint, and says nothing was charged when it has none", async () => {
    const withHint = vi.fn().mockResolvedValue(json({ error: { message: "m", hint: "Try a different card." } }, 400));
    await expect(startCheckout("a1", "single", withHint as never)).resolves.toEqual({ kind: "failed", note: "Try a different card." });

    const bare = vi.fn().mockResolvedValue(json({}, 500));
    await expect(startCheckout("a1", "single", bare as never)).resolves.toEqual({ kind: "failed", note: COULD_NOT_START });
  });

  it("says nothing was charged when the request never got out", async () => {
    const f = vi.fn().mockRejectedValue(new Error("offline"));
    await expect(startCheckout("a1", "single", f as never)).resolves.toEqual({ kind: "failed", note: COULD_NOT_REACH });
  });
});

describe("spending a report already bought", () => {
  it("unlocks", async () => {
    const f = vi.fn().mockResolvedValue(json({ unlocked: true }));
    await expect(useCredit("a1", f as never)).resolves.toEqual({ unlocked: true });
  });

  it("does not claim an unlock the server did not give", async () => {
    const f = vi.fn().mockResolvedValue(json({ error: { message: "No reports left." } }, 402));
    await expect(useCredit("a1", f as never)).resolves.toEqual({ unlocked: false, note: "No reports left." });
  });
});

describe("waiting for the webhook", () => {
  it("is paid only when the server says so", async () => {
    await expect(isPaid("a1", vi.fn().mockResolvedValue(json({ paid: true })) as never)).resolves.toBe(true);
    await expect(isPaid("a1", vi.fn().mockResolvedValue(json({ paid: false })) as never)).resolves.toBe(false);
  });

  it("treats network trouble as 'not yet', never as an answer", async () => {
    await expect(isPaid("a1", vi.fn().mockRejectedValue(new Error("offline")) as never)).resolves.toBe(false);
  });

  it("escapes the id, so an analysis id can never build the URL", async () => {
    const f = vi.fn().mockResolvedValue(json({ paid: false }));
    await isPaid("a/../b?x=1", f as never);
    expect(f.mock.calls[0]![0]).toBe("/api/entitlement/a%2F..%2Fb%3Fx%3D1");
  });

  it("never says the payment failed when the webhook is only slow", async () => {
    // The money may well have been taken. Saying "failed" here is the one
    // thing this screen must not do.
    expect(SLOW.head).toBe("This is taking longer than usual.");
    expect(SLOW.sub).toContain("Your payment is safe");
    expect(SLOW.sub).toContain("unlocks at this same link");
    expect(`${SLOW.head} ${SLOW.sub}`).not.toMatch(/fail|error|wrong|charged/i);
  });
});

describe("the balance line", () => {
  it("counts in words at one", () => {
    expect(reportsLeftLine(1)).toBe("You have one report left.");
    expect(reportsLeftLine(3)).toBe("You have 3 reports left.");
  });
});
