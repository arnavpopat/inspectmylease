/**
 * The three ways to pay.
 *
 *   single     one report, no account. Nothing about the product changes.
 *   pack       five reports. The other four need somewhere to live, so
 *              buying one creates an account.
 *   unlimited  a month. Also an account, for the same reason.
 *
 * The property that matters most is at the bottom: a report someone
 * actually opened stays open forever, including after the subscription
 * that opened it has lapsed. What lapses is unlocking more.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createMockClassifier, isGated, type AnalysisResult } from "@inspectmylease/engine";
import { PLANS, PLAN_ORDER } from "../../lib/pricing";
import { createApp, type AnalyzeEnvelope, type ApiError } from "../src/app";
import { MemoryAuth, SESSION_COOKIE, hashToken, type Mailer } from "../src/auth";
import type { CheckoutClient, CheckoutEvent, CreateSessionInput } from "../src/checkout";
import { MemoryEntitlements, isActiveSubscription } from "../src/entitlements";
import { MemoryStore } from "../src/store";

const HOSTILE = readFileSync(new URL("../../engine/test/fixtures/hostile-lease.txt", import.meta.url), "utf8");
const BASE = "http://test.local";
const CONTEXT = { lease_type: "direct", monthly_rent_cents: 240000 };
const SECRET = "whsec_test";

function fakeStripe() {
  const sessions: CreateSessionInput[] = [];
  const client: CheckoutClient = {
    async createSession(input) {
      sessions.push(input);
      return { id: `cs_${sessions.length}`, url: `https://checkout.stripe.com/c/pay/cs_${sessions.length}` };
    },
    constructEvent(payload, signature) {
      if (signature !== `${SECRET}:${payload.length}`) throw new Error("signature mismatch");
      return JSON.parse(payload) as CheckoutEvent;
    },
  };
  return { client, sessions, sign: (e: CheckoutEvent) => ({ payload: JSON.stringify(e), signature: `${SECRET}:${JSON.stringify(e).length}` }) };
}

function harness(over: Partial<Parameters<typeof createApp>[0]> = {}) {
  const store = new MemoryStore();
  const entitlements = new MemoryEntitlements();
  const auth = new MemoryAuth();
  const stripe = fakeStripe();
  const sent: Array<{ to: string; text: string }> = [];
  const mailer: Mailer = { async send(m) { sent.push(m); } };
  const clock = { t: Date.parse("2026-09-16T08:00:00.000Z") };
  const app = createApp({ store, classifier: createMockClassifier(), entitlements, auth, mailer, checkout: stripe.client, now: () => clock.t, ...over });
  return { app, store, entitlements, auth, stripe, sent, clock, mailer };
}

const post = (a: ReturnType<typeof createApp>, path: string, body: unknown, headers: Record<string, string> = {}, ip = "4.4.4.4") =>
  a.fetch(new Request(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }), { ip });

async function analyzed(a: ReturnType<typeof createApp>, ip = "4.4.4.4", headers: Record<string, string> = {}): Promise<string> {
  const res = await a.fetch(
    new Request(`${BASE}/api/analyze`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ text: HOSTILE, context: CONTEXT }) }),
    { ip },
  );
  return ((await res.json()) as AnalyzeEnvelope).analysis.analysis_id;
}
const report = (a: ReturnType<typeof createApp>, id: string, headers: Record<string, string> = {}) =>
  a.fetch(new Request(`${BASE}/r/${id}`, { headers: { accept: "application/json", ...headers } }));
const asBrowser = (cookie: string): Record<string, string> => ({ cookie: `${SESSION_COOKIE}=${cookie}` });

function completed(over: Partial<CheckoutEvent["session"]> & { id?: string } = {}, eventId = "evt_1"): CheckoutEvent {
  return {
    id: eventId,
    type: "checkout.session.completed",
    subscription: null,
    session: {
      id: "cs_1",
      payment_status: "paid",
      amount_total: PLANS.single.price_cents,
      currency: "usd",
      analysis_id: null,
      plan: "single",
      email: null,
      subscription_id: null,
      ...over,
    },
  };
}

/** Signs in as an address that already has an account, and returns the cookie. */
async function signIn(h: ReturnType<typeof harness>, email: string): Promise<string> {
  await post(h.app, "/api/auth/request", { email }, {}, "4.4.4.9");
  const text = h.sent[h.sent.length - 1]!.text;
  const token = new URL(/\S+\/auth\/callback\?token=\S+/.exec(text)![0]).searchParams.get("token")!;
  const res = await h.app.fetch(new Request(`${BASE}/auth/callback?token=${encodeURIComponent(token)}`));
  const header = res.headers.get("set-cookie")!;
  return header.slice(header.indexOf("=") + 1, header.indexOf(";"));
}

describe("the prices", () => {
  it("are the three the product sells, and nothing writes them down twice", async () => {
    expect(PLANS.single.price_cents).toBe(699);
    expect(PLANS.pack.price_cents).toBe(999);
    expect(PLANS.unlimited.price_cents).toBe(1499);
    expect(PLANS.unlimited.kind).toBe("subscription");
    expect(PLANS.single.kind).toBe("payment");
    expect(PLANS.pack.kind).toBe("payment");

    // The envelope carries them, so no page has its own copy.
    const h = harness();
    const id = await analyzed(h.app);
    const body = (await (await report(h.app, id)).json()) as AnalyzeEnvelope;
    expect(body.meta.plans.map((p) => p.price_cents)).toEqual([699, 999, 1499]);
    expect(body.meta.plans.map((p) => p.recurring)).toEqual([false, false, true]);
    expect(body.meta.price_cents).toBe(699);
  });

  it("every plan needs an account, because the flow asks for one first", () => {
    // Changed 2026-09-18 with the Clerk flow: a reader signs in before the
    // paywall, so there is no longer a plan that can be bought anonymously.
    for (const id of PLAN_ORDER) expect(PLANS[id].needs_account, id).toBe(true);
  });
});

describe("one report", () => {
  it("unlocks that report and creates no account at all", async () => {
    const h = harness();
    const id = await analyzed(h.app);
    const { payload, signature } = h.stripe.sign(completed({ analysis_id: id, plan: "single" }));
    await post(h.app, "/api/stripe/webhook", payload, { "stripe-signature": signature });

    expect(isGated(((await (await report(h.app, id)).json()) as AnalyzeEnvelope).analysis)).toBe(false);
    expect(h.auth.users.size).toBe(0);
    expect(h.sent).toHaveLength(0); // nothing emailed, because there is no account
  });

  it("must name a report, because that is what is being bought", async () => {
    const h = harness();
    const res = await post(h.app, "/api/checkout", { plan: "single" });
    expect(res.status).toBe(400);
  });
});

describe("five reports", () => {
  it("unlocks the one being read, banks the other four, and makes an account for them", async () => {
    const h = harness();
    const id = await analyzed(h.app);
    const { payload, signature } = h.stripe.sign(completed({ analysis_id: id, plan: "pack", email: "Buyer@Example.com", amount_total: PLANS.pack.price_cents }));
    const hook = await post(h.app, "/api/stripe/webhook", payload, { "stripe-signature": signature });
    expect(hook.status).toBe(200);

    // The report they were reading is open.
    expect(isGated(((await (await report(h.app, id)).json()) as AnalyzeEnvelope).analysis)).toBe(false);
    // An account exists, holding the other four.
    expect(h.auth.users.size).toBe(1);
    const user = [...h.auth.users.values()][0]!;
    expect(user.email).toBe("buyer@example.com");
    expect(await h.entitlements.credits(user.user_id)).toBe(4);
    // And they were sent a way in, because they never chose a password.
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.to).toBe("buyer@example.com");
  });

  it("spends one on the next report, and says how many are left", async () => {
    const h = harness();
    const first = await analyzed(h.app);
    const bought = h.stripe.sign(completed({ analysis_id: first, plan: "pack", email: "buyer@example.com" }));
    await post(h.app, "/api/stripe/webhook", bought.payload, { "stripe-signature": bought.signature });
    const cookie = await signIn(h, "buyer@example.com");

    const second = await analyzed(h.app, "4.4.4.5");
    expect(isGated(((await (await report(h.app, second, asBrowser(cookie))).json()) as AnalyzeEnvelope).analysis)).toBe(true);

    const res = await post(h.app, "/api/unlock", { analysis_id: second }, asBrowser(cookie));
    expect(res.status).toBe(200);
    expect((await res.json()) as { remaining: number }).toMatchObject({ unlocked: true, remaining: 3 });
    expect(isGated(((await (await report(h.app, second, asBrowser(cookie))).json()) as AnalyzeEnvelope).analysis)).toBe(false);
    // And it stays open for anyone with the link, signed in or not.
    expect(isGated(((await (await report(h.app, second)).json()) as AnalyzeEnvelope).analysis)).toBe(false);
  });

  it("runs out, and says so instead of unlocking a sixth", async () => {
    const h = harness();
    const first = await analyzed(h.app);
    const bought = h.stripe.sign(completed({ analysis_id: first, plan: "pack", email: "buyer@example.com" }));
    await post(h.app, "/api/stripe/webhook", bought.payload, { "stripe-signature": bought.signature });
    const cookie = await signIn(h, "buyer@example.com");

    // Four banked, so four unlocks succeed and the next has nothing left.
    for (const ip of ["4.4.4.5", "4.4.4.6", "4.4.4.7", "4.4.4.9"]) {
      const id = await analyzed(h.app, ip);
      expect((await post(h.app, "/api/unlock", { analysis_id: id }, asBrowser(cookie))).status).toBe(200);
    }
    const sixth = await analyzed(h.app, "4.4.4.10");
    const res = await post(h.app, "/api/unlock", { analysis_id: sixth }, asBrowser(cookie));
    expect(res.status).toBe(402);
    const body = (await res.json()) as ApiError;
    expect(body.error.code).toBe("no_reports_left");
    expect(body.error.hint).toMatch(/buy this one on its own/);
    expect(isGated(((await (await report(h.app, sixth)).json()) as AnalyzeEnvelope).analysis)).toBe(true);
  });

  it("cannot be spent by someone who is not signed in", async () => {
    const h = harness();
    const id = await analyzed(h.app);
    const res = await post(h.app, "/api/unlock", { analysis_id: id });
    expect(res.status).toBe(401);
    expect(isGated(((await (await report(h.app, id)).json()) as AnalyzeEnvelope).analysis)).toBe(true);
  });

  it("does not spend one on a report that is already free", async () => {
    const h = harness();
    const first = await analyzed(h.app);
    const bought = h.stripe.sign(completed({ analysis_id: first, plan: "pack", email: "buyer@example.com" }));
    await post(h.app, "/api/stripe/webhook", bought.payload, { "stripe-signature": bought.signature });
    const cookie = await signIn(h, "buyer@example.com");
    const user = [...h.auth.users.values()][0]!;

    const clean = readFileSync(new URL("../../engine/test/fixtures/clean-lease.txt", import.meta.url), "utf8");
    const res = await h.app.fetch(
      new Request(`${BASE}/api/analyze`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: clean, context: CONTEXT }) }),
      { ip: "4.4.4.8" },
    );
    const cleanId = ((await res.json()) as AnalyzeEnvelope).analysis.analysis_id;
    expect((await post(h.app, "/api/unlock", { analysis_id: cleanId }, asBrowser(cookie))).status).toBe(400);
    expect(await h.entitlements.credits(user.user_id)).toBe(4); // nothing spent
  });
});

describe("a month of reports", () => {
  it("opens every report the subscriber looks at, without being asked", async () => {
    const h = harness();
    const first = await analyzed(h.app);
    const bought = h.stripe.sign(completed({ analysis_id: first, plan: "unlimited", email: "sub@example.com", subscription_id: "sub_1", amount_total: PLANS.unlimited.price_cents }));
    await post(h.app, "/api/stripe/webhook", bought.payload, { "stripe-signature": bought.signature });
    const cookie = await signIn(h, "sub@example.com");

    for (const ip of ["4.4.4.5", "4.4.4.6", "4.4.4.7"]) {
      const id = await analyzed(h.app, ip);
      // Just opening it is enough. No button, no credit spent.
      const body = (await (await report(h.app, id, asBrowser(cookie))).json()) as AnalyzeEnvelope;
      expect(isGated(body.analysis)).toBe(false);
    }
    const user = [...h.auth.users.values()][0]!;
    expect(await h.entitlements.credits(user.user_id)).toBe(0); // it keeps no balance
  });

  it("opens nothing for a stranger with the same link", async () => {
    const h = harness();
    const first = await analyzed(h.app);
    const bought = h.stripe.sign(completed({ analysis_id: first, plan: "unlimited", email: "sub@example.com", subscription_id: "sub_1" }));
    await post(h.app, "/api/stripe/webhook", bought.payload, { "stripe-signature": bought.signature });

    const other = await analyzed(h.app, "4.4.4.5");
    expect(isGated(((await (await report(h.app, other)).json()) as AnalyzeEnvelope).analysis)).toBe(true);
  });

  it("stops opening new reports when it is cancelled", async () => {
    const h = harness();
    const first = await analyzed(h.app);
    const bought = h.stripe.sign(completed({ analysis_id: first, plan: "unlimited", email: "sub@example.com", subscription_id: "sub_1" }));
    await post(h.app, "/api/stripe/webhook", bought.payload, { "stripe-signature": bought.signature });
    const cookie = await signIn(h, "sub@example.com");

    const cancel = h.stripe.sign({
      id: "evt_cancel",
      type: "customer.subscription.deleted",
      session: null,
      subscription: { id: "sub_1", status: "canceled", current_period_end: "2026-09-16T07:00:00.000Z" },
    });
    await post(h.app, "/api/stripe/webhook", cancel.payload, { "stripe-signature": cancel.signature });

    const after = await analyzed(h.app, "4.4.4.5");
    expect(isGated(((await (await report(h.app, after, asBrowser(cookie))).json()) as AnalyzeEnvelope).analysis)).toBe(true);
  });

  it("but every report already opened stays open, forever", async () => {
    const h = harness();
    const first = await analyzed(h.app);
    const bought = h.stripe.sign(completed({ analysis_id: first, plan: "unlimited", email: "sub@example.com", subscription_id: "sub_1" }));
    await post(h.app, "/api/stripe/webhook", bought.payload, { "stripe-signature": bought.signature });
    const cookie = await signIn(h, "sub@example.com");

    const read = await analyzed(h.app, "4.4.4.5");
    expect(isGated(((await (await report(h.app, read, asBrowser(cookie))).json()) as AnalyzeEnvelope).analysis)).toBe(false);

    const cancel = h.stripe.sign({
      id: "evt_cancel",
      type: "customer.subscription.deleted",
      session: null,
      subscription: { id: "sub_1", status: "canceled", current_period_end: "2026-09-16T07:00:00.000Z" },
    });
    await post(h.app, "/api/stripe/webhook", cancel.payload, { "stripe-signature": cancel.signature });

    // A year later, signed out, from another machine.
    h.clock.t += 365 * 24 * 60 * 60 * 1000;
    for (const headers of [{}, asBrowser(cookie)]) {
      expect(isGated(((await (await report(h.app, read, headers)).json()) as AnalyzeEnvelope).analysis)).toBe(false);
      expect(isGated(((await (await report(h.app, first, headers)).json()) as AnalyzeEnvelope).analysis)).toBe(false);
    }
  });

  it("a lapsed period stops counting even before Stripe says anything", () => {
    const base = { user_id: "u", stripe_subscription_id: "sub_1", updated_at: "t" };
    expect(isActiveSubscription({ ...base, status: "active", current_period_end: "2026-10-01T00:00:00.000Z" }, "2026-09-16T08:00:00.000Z")).toBe(true);
    expect(isActiveSubscription({ ...base, status: "active", current_period_end: "2026-09-01T00:00:00.000Z" }, "2026-09-16T08:00:00.000Z")).toBe(false);
    // A card that is failing stops new reports; it does not close old ones.
    expect(isActiveSubscription({ ...base, status: "past_due", current_period_end: "2026-10-01T00:00:00.000Z" }, "2026-09-16T08:00:00.000Z")).toBe(false);
    expect(isActiveSubscription({ ...base, status: "trialing", current_period_end: "2026-10-01T00:00:00.000Z" }, "2026-09-16T08:00:00.000Z")).toBe(true);
    expect(isActiveSubscription(null, "2026-09-16T08:00:00.000Z")).toBe(false);
  });
});

describe("what the account page says", () => {
  it("reports what is left and whether the month is running", async () => {
    const h = harness();
    const id = await analyzed(h.app);
    const bought = h.stripe.sign(completed({ analysis_id: id, plan: "pack", email: "buyer@example.com" }));
    await post(h.app, "/api/stripe/webhook", bought.payload, { "stripe-signature": bought.signature });
    const cookie = await signIn(h, "buyer@example.com");

    const body = (await (await h.app.fetch(new Request(`${BASE}/api/account`, { headers: asBrowser(cookie) }))).json()) as {
      reports_left: number;
      subscribed: boolean;
    };
    expect(body).toMatchObject({ reports_left: 4, subscribed: false });
  });
});

describe("paying for something that needs an account", () => {
  it("does not lose the report when Stripe gives us no address", async () => {
    const h = harness();
    const id = await analyzed(h.app);
    const { payload, signature } = h.stripe.sign(completed({ analysis_id: id, plan: "pack", email: null }));
    const res = await post(h.app, "/api/stripe/webhook", payload, { "stripe-signature": signature });
    expect(res.status).toBe(200);
    // The report they were reading is still unlocked; only the extra two
    // are stranded, and the log says so.
    expect(isGated(((await (await report(h.app, id)).json()) as AnalyzeEnvelope).analysis)).toBe(false);
    expect(h.auth.users.size).toBe(0);
  });

  it("attaches the report to the account that bought it", async () => {
    const h = harness();
    const id = await analyzed(h.app);
    const { payload, signature } = h.stripe.sign(completed({ analysis_id: id, plan: "pack", email: "buyer@example.com" }));
    await post(h.app, "/api/stripe/webhook", payload, { "stripe-signature": signature });
    const user = [...h.auth.users.values()][0]!;
    expect((await h.store.get(id))!.user_id).toBe(user.user_id);
  });

  it("uses the account someone is already signed into rather than making another", async () => {
    const h = harness();
    await post(h.app, "/api/auth/request", { email: "buyer@example.com" });
    const cookie = await signIn(h, "buyer@example.com");
    const id = await analyzed(h.app, "4.4.4.5", asBrowser(cookie));

    await post(h.app, "/api/checkout", { analysis_id: id, plan: "pack" }, asBrowser(cookie));
    // Stripe is told who is buying, so it does not ask again.
    expect(h.stripe.sessions[0]!.customer_email).toBe("buyer@example.com");

    const { payload, signature } = h.stripe.sign(completed({ analysis_id: id, plan: "pack", email: "buyer@example.com" }));
    await post(h.app, "/api/stripe/webhook", payload, { "stripe-signature": signature });
    expect(h.auth.users.size).toBe(1);
  });
});

describe("subscribing from nowhere in particular", () => {
  it("is allowed, and comes back to the list rather than to a report", async () => {
    const h = harness();
    const res = await post(h.app, "/api/checkout", { plan: "unlimited" });
    expect(res.status).toBe(200);
    const args = h.stripe.sessions[0]!;
    expect(args.analysis_id).toBeNull();
    expect(args.success_url).toContain("/account");
    expect(args.plan).toBe("unlimited");
  });

  it("rejects a plan that is not one of the three", async () => {
    const h = harness();
    const id = await analyzed(h.app);
    expect((await post(h.app, "/api/checkout", { analysis_id: id, plan: "free_forever" })).status).toBe(400);
  });
});
