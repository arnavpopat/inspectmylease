/**
 * Paying for a report, end to end, with a fake Stripe.
 *
 * The three things that decide whether this is safe:
 *
 *   - Only the webhook grants access. The success redirect is a URL anyone
 *     can type, and typing it must unlock nothing.
 *   - An unsigned or wrongly signed webhook grants nothing.
 *   - Stripe delivers at least once, so the same event arriving twice must
 *     do the work once.
 *
 * And the one that decides whether it is fair: someone who closes the tab
 * before Stripe redirects them still gets what they paid for.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { createMockClassifier, isGated, type AnalysisResult, type AnonResult } from "@inspectmylease/engine";
import { REPORT_CURRENCY, REPORT_PRICE_CENTS } from "../../lib/pricing";
import { createApp, type AnalyzeEnvelope, type ApiError } from "../src/app";
import { cancelUrl, successUrl, type CheckoutClient, type CheckoutEvent, type CreateSessionInput } from "../src/checkout";
import { MemoryEntitlements } from "../src/entitlements";
import { MemoryStore } from "../src/store";
import { SqliteStore } from "../src/sqlite-store";

const HOSTILE = readFileSync(new URL("../../engine/test/fixtures/hostile-lease.txt", import.meta.url), "utf8");
const CLEAN = readFileSync(new URL("../../engine/test/fixtures/clean-lease.txt", import.meta.url), "utf8");
const BASE = "http://test.local";
const CONTEXT = { lease_type: "direct", monthly_rent_cents: 240000 };

/**
 * A Stripe stand-in. It signs with a shared secret rather than Stripe's
 * scheme, which is enough to prove the app refuses what it cannot verify.
 */
function fakeStripe(secret = "whsec_test"): CheckoutClient & { sessions: CreateArgs[]; sign(e: CheckoutEvent): { payload: string; signature: string } } {
  const sessions: CreateArgs[] = [];
  return {
    sessions,
    async createSession(input) {
      sessions.push(input);
      return { id: `cs_test_${sessions.length}`, url: `https://checkout.stripe.com/c/pay/cs_test_${sessions.length}` };
    },
    constructEvent(payload, signature) {
      if (signature !== `${secret}:${payload.length}`) throw new Error("signature mismatch");
      return JSON.parse(payload) as CheckoutEvent;
    },
    sign(e) {
      const payload = JSON.stringify(e);
      return { payload, signature: `${secret}:${payload.length}` };
    },
  };
}
type CreateArgs = CreateSessionInput;

function paidEvent(analysisId: string | null, over: Partial<CheckoutEvent> = {}): CheckoutEvent {
  return {
    id: "evt_test_1",
    type: "checkout.session.completed",
    subscription: null,
    session: {
      id: "cs_test_1",
      payment_status: "paid",
      amount_total: REPORT_PRICE_CENTS,
      currency: REPORT_CURRENCY,
      analysis_id: analysisId,
      plan: "single",
      email: null,
      subscription_id: null,
    },
    ...over,
  };
}

function makeApp() {
  const store = new MemoryStore();
  const entitlements = new MemoryEntitlements();
  const checkout = fakeStripe();
  const app = createApp({ store, classifier: createMockClassifier(), entitlements, checkout });
  return { app, store, entitlements, checkout };
}

const post = (a: ReturnType<typeof createApp>, path: string, body: unknown, headers: Record<string, string> = {}) =>
  a.fetch(new Request(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }), { ip: "9.9.9.9" });

async function analyzed(a: ReturnType<typeof createApp>, text = HOSTILE, ip = "9.9.9.9"): Promise<string> {
  const res = await a.fetch(
    new Request(`${BASE}/api/analyze`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, context: CONTEXT }) }),
    { ip },
  );
  const body = (await res.json()) as AnalyzeEnvelope;
  return body.analysis.analysis_id;
}
const fetchReport = (a: ReturnType<typeof createApp>, id: string) => a.fetch(new Request(`${BASE}/r/${id}`, { headers: { accept: "application/json" } }));

describe("starting a payment", () => {
  it("creates a hosted session carrying the analysis id, and hands back the URL", async () => {
    const { app, checkout } = makeApp();
    const id = await analyzed(app);
    const res = await post(app, "/api/checkout", { analysis_id: id });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string; session_id: string };
    expect(body.url).toContain("checkout.stripe.com");
    expect(checkout.sessions).toHaveLength(1);
    expect(checkout.sessions[0]!.analysis_id).toBe(id);
  });

  it("builds both return URLs from the configured origin, with no host written by hand", async () => {
    const { app, checkout } = makeApp();
    const id = await analyzed(app);
    await post(app, "/api/checkout", { analysis_id: id });
    const args = checkout.sessions[0]!;
    expect(args.success_url).toBe(successUrl(id));
    expect(args.cancel_url).toBe(cancelUrl(id));
    // Both point at this report, on whatever origin lib/origin resolved.
    for (const u of [args.success_url, args.cancel_url]) expect(u).toContain(`/r/${id}`);
    // The source carries no literal of its own.
    const src = readFileSync(new URL("../src/checkout.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/https?:\/\/(?!checkout\.stripe)/);
  });

  it("refuses to sell a report that is already free in full", async () => {
    const { app } = makeApp();
    const id = await analyzed(app, CLEAN, "9.9.9.8");
    const res = await post(app, "/api/checkout", { analysis_id: id });
    expect(res.status).toBe(400);
    expect(((await res.json()) as ApiError).error.code).toBe("nothing_to_sell");
  });

  it("refuses a report that does not exist, and a request that names none", async () => {
    const { app } = makeApp();
    expect((await post(app, "/api/checkout", { analysis_id: "01a0a943-ca07-7dd7-8f68-8e4590763a2b" })).status).toBe(404);
    expect((await post(app, "/api/checkout", { nope: 1 })).status).toBe(400);
    expect((await post(app, "/api/checkout", "not json")).status).toBe(400);
  });

  it("does not charge twice for a report already paid for", async () => {
    const { app, entitlements, checkout } = makeApp();
    const id = await analyzed(app);
    await entitlements.grant({ analysis_id: id, granted_at: new Date().toISOString(), stripe_session_id: "cs_prev", amount_cents: REPORT_PRICE_CENTS, currency: REPORT_CURRENCY });
    const res = await post(app, "/api/checkout", { analysis_id: id });
    expect(res.status).toBe(200);
    expect((await res.json()) as { already_paid: boolean }).toMatchObject({ already_paid: true });
    expect(checkout.sessions).toHaveLength(0); // no session was opened
  });

  it("says so plainly when payment is not configured, rather than half-starting one", async () => {
    const app = createApp({ store: new MemoryStore(), classifier: createMockClassifier() });
    const id = await analyzed(app);
    const res = await post(app, "/api/checkout", { analysis_id: id });
    expect(res.status).toBe(503);
    const body = (await res.json()) as ApiError;
    expect(body.error.code).toBe("checkout_unavailable");
    expect(body.error.hint).toMatch(/Nothing was charged/);
  });
});

describe("the webhook is the only thing that grants access", () => {
  let app: ReturnType<typeof createApp>;
  let entitlements: MemoryEntitlements;
  let checkout: ReturnType<typeof fakeStripe>;
  let id: string;

  beforeEach(async () => {
    const made = makeApp();
    app = made.app;
    entitlements = made.entitlements;
    checkout = made.checkout;
    id = await analyzed(app);
  });

  it("unlocks the report when a paid session arrives", async () => {
    const before = (await (await fetchReport(app, id)).json()) as AnalyzeEnvelope;
    expect(isGated(before.analysis)).toBe(true);

    const { payload, signature } = checkout.sign(paidEvent(id));
    const hook = await post(app, "/api/stripe/webhook", payload, { "stripe-signature": signature });
    expect(hook.status).toBe(200);
    expect((await hook.json()) as { granted: string }).toMatchObject({ granted: id });

    const after = (await (await fetchReport(app, id)).json()) as AnalyzeEnvelope;
    expect(isGated(after.analysis)).toBe(false);
    const full = after.analysis as AnalysisResult;
    expect(full.flags.length).toBeGreaterThan(0);
    expect(full.flags[0]!.plain_english).toBeTruthy();
    expect(after.meta.purchasable).toBe(false); // nothing left to sell
  });

  it("grants nothing on an unsigned or wrongly signed body, however real it looks", async () => {
    const { payload, signature } = checkout.sign(paidEvent(id));
    expect((await post(app, "/api/stripe/webhook", payload)).status).toBe(400);
    expect((await post(app, "/api/stripe/webhook", payload, { "stripe-signature": "t=1,v1=forged" })).status).toBe(400);
    expect(await entitlements.isPaid(id)).toBe(false);
    // Nor does the signature from one body carry another.
    const other = checkout.sign(paidEvent(id, { id: "evt_other" }));
    expect((await post(app, "/api/stripe/webhook", `${payload} `, { "stripe-signature": other.signature })).status).toBe(400);
    expect(await entitlements.isPaid(id)).toBe(false);
  });

  it("grants nothing when the reader merely visits the success URL", async () => {
    // The redirect Stripe sends the browser to, typed by hand.
    const visited = await app.fetch(new Request(`${BASE}/r/${id}?paid=1`, { headers: { accept: "application/json" } }));
    expect(visited.status).toBe(200);
    expect(isGated(((await visited.json()) as AnalyzeEnvelope).analysis)).toBe(true);
    expect(await entitlements.isPaid(id)).toBe(false);
  });

  it("ignores a session that was not paid", async () => {
    const { payload, signature } = checkout.sign(paidEvent(id, { session: { id: "cs_x", payment_status: "unpaid", amount_total: 999, currency: "usd", analysis_id: id, plan: "single", email: null, subscription_id: null } }));
    const res = await post(app, "/api/stripe/webhook", payload, { "stripe-signature": signature });
    expect(res.status).toBe(200);
    expect(await entitlements.isPaid(id)).toBe(false);
  });

  it("ignores an event type it does not act on", async () => {
    const { payload, signature } = checkout.sign({ id: "evt_other_type", type: "payment_intent.created", session: null, subscription: null });
    const res = await post(app, "/api/stripe/webhook", payload, { "stripe-signature": signature });
    expect(res.status).toBe(200);
    expect((await res.json()) as { ignored: string }).toMatchObject({ ignored: "payment_intent.created" });
  });
});

describe("the same event delivered twice", () => {
  it("does the work once and answers 200 both times", async () => {
    const { app, entitlements, checkout } = makeApp();
    const id = await analyzed(app);
    const { payload, signature } = checkout.sign(paidEvent(id));

    const first = await post(app, "/api/stripe/webhook", payload, { "stripe-signature": signature });
    const second = await post(app, "/api/stripe/webhook", payload, { "stripe-signature": signature });

    expect(first.status).toBe(200);
    expect((await first.json()) as { granted: string }).toMatchObject({ granted: id });
    // 200, so Stripe stops retrying, but nothing happened the second time.
    expect(second.status).toBe(200);
    expect((await second.json()) as { duplicate: boolean }).toMatchObject({ duplicate: true });
    expect(entitlements.events.size).toBe(1);
    expect(await entitlements.isPaid(id)).toBe(true);
  });

  it("keeps the first grant's record when a second payment arrives for the same report", async () => {
    const { app, entitlements, checkout } = makeApp();
    const id = await analyzed(app);
    const firstPayment = checkout.sign(paidEvent(id));
    await post(app, "/api/stripe/webhook", firstPayment.payload, { "stripe-signature": firstPayment.signature });
    // A different event, same report: someone paid twice.
    const again = checkout.sign(paidEvent(id, { id: "evt_test_2", session: { id: "cs_test_9", payment_status: "paid", amount_total: 999, currency: "usd", analysis_id: id, plan: "single", email: null, subscription_id: null } }));
    await post(app, "/api/stripe/webhook", again.payload, { "stripe-signature": again.signature });
    expect((await entitlements.get(id))!.stripe_session_id).toBe("cs_test_1");
  });

  it("is idempotent in the database too, where two deliveries can race", async () => {
    const store = new SqliteStore(":memory:");
    const ent = store.entitlements();
    const seen = await Promise.all([
      ent.markEventSeen("evt_race", "checkout.session.completed", "t"),
      ent.markEventSeen("evt_race", "checkout.session.completed", "t"),
    ]);
    expect(seen.filter(Boolean)).toHaveLength(1);
    store.close();
  });
});

describe("the reader closed the tab before Stripe sent them back", () => {
  it("still gets the report they paid for, at the same link, with no session", async () => {
    const { app, entitlements, checkout } = makeApp();
    const id = await analyzed(app);

    // They pay. The webhook lands. They never return to the success URL.
    const { payload, signature } = checkout.sign(paidEvent(id));
    await post(app, "/api/stripe/webhook", payload, { "stripe-signature": signature });
    expect(await entitlements.isPaid(id)).toBe(true);

    // Days later, a cold request with no cookie, no header, nothing.
    const later = await app.fetch(new Request(`${BASE}/r/${id}`, { headers: { accept: "application/json" } }));
    expect(isGated(((await later.json()) as AnalyzeEnvelope).analysis)).toBe(false);
  });

  it("survives the database being closed and reopened, because it is not session state", async () => {
    const store = new SqliteStore(":memory:");
    const entitlements = store.entitlements();
    const app = createApp({ store, classifier: createMockClassifier(), entitlements, checkout: fakeStripe() });
    const id = await analyzed(app);
    await entitlements.grant({ analysis_id: id, granted_at: "2026-01-01T00:00:00.000Z", stripe_session_id: "cs_1", amount_cents: REPORT_PRICE_CENTS, currency: REPORT_CURRENCY });

    // A second app over the same database, as a restarted server would be.
    const restarted = createApp({ store, classifier: null, entitlements: store.entitlements() });
    const res = await restarted.fetch(new Request(`${BASE}/r/${id}`, { headers: { accept: "application/json" } }));
    expect(isGated(((await res.json()) as AnalyzeEnvelope).analysis)).toBe(false);
    store.close();
  });
});

describe("the page waiting for the webhook", () => {
  it("reports not-paid, then paid, and is never cached", async () => {
    const { app, checkout } = makeApp();
    const id = await analyzed(app);

    const before = await app.fetch(new Request(`${BASE}/api/entitlement/${id}`));
    expect(before.headers.get("cache-control")).toBe("no-store");
    expect((await before.json()) as { paid: boolean }).toMatchObject({ analysis_id: id, paid: false });

    const { payload, signature } = checkout.sign(paidEvent(id));
    await post(app, "/api/stripe/webhook", payload, { "stripe-signature": signature });

    expect((await (await app.fetch(new Request(`${BASE}/api/entitlement/${id}`))).json()) as { paid: boolean }).toMatchObject({ paid: true });
  });

  it("a locked report is never cached, so paying is not hidden by a stale copy", async () => {
    const { app, checkout } = makeApp();
    const id = await analyzed(app);
    expect((await fetchReport(app, id)).headers.get("cache-control")).toBe("no-store");

    const { payload, signature } = checkout.sign(paidEvent(id));
    await post(app, "/api/stripe/webhook", payload, { "stripe-signature": signature });
    // Once paid, the report never changes again and may be cached hard.
    expect((await fetchReport(app, id)).headers.get("cache-control")).toContain("immutable");
  });
});
