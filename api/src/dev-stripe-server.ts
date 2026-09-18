/**
 * dev-stripe-server.ts — the whole payment flow, locally, with no Stripe
 * account and no keys.
 *
 * It stands in for Stripe twice: it serves a page where the real hosted
 * checkout would be, and it posts the webhook that the real Stripe would
 * post. Everything on our side of the boundary is the real code.
 *
 * Development only. It is never imported by ./server.ts.
 *
 *   npx tsx src/dev-stripe-server.ts
 */
import { createServer } from "node:http";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createMockClassifier } from "@inspectmylease/engine";
import { INTERNAL_REQUEST_ORIGIN, baseUrl } from "../../lib/origin";
import { PLANS, isPlanId } from "../../lib/pricing";
import { createApp } from "./app";
import type { CheckoutClient, CheckoutEvent } from "./checkout";
import { SqliteStore } from "./sqlite-store";

const port = Number(process.env["PORT"] ?? 3001);
const dbPath = process.env["DATABASE_PATH"] ?? "./data/dev-stripe.sqlite";
mkdirSync(dirname(dbPath), { recursive: true });

const SIGNATURE = "dev-signature";
let counter = 0;
const pending = new Map<string, { analysis_id: string | null; plan: string; email: string | undefined; success_url: string }>();

const checkout: CheckoutClient = {
  async createSession(input) {
    counter += 1;
    const id = `cs_dev_${counter}`;
    pending.set(id, { analysis_id: input.analysis_id, plan: input.plan, email: input.customer_email, success_url: input.success_url });
    return { id, url: `${baseUrl()}/dev/checkout/${id}` };
  },
  constructEvent(payload, signature) {
    if (signature !== SIGNATURE) throw new Error("signature mismatch");
    return JSON.parse(payload) as CheckoutEvent;
  },
};

const store = new SqliteStore(dbPath);
const html = readFileSync(fileURLToPath(new URL("../../web/index.html", import.meta.url)), "utf8");
let sampleReport: string | undefined;
try {
  sampleReport = readFileSync(fileURLToPath(new URL("../../web/sample-report.json", import.meta.url)), "utf8");
} catch {
  sampleReport = undefined;
}

const app = createApp({
  store,
  classifier: createMockClassifier(),
  classificationCache: store.classificationCache(),
  entitlements: store.entitlements(),
  auth: store.auth(),
  checkout,
  html,
  ...(sampleReport !== undefined ? { sampleReport } : {}),
  log: (m, extra) => console.error(m, extra ?? ""),
});

/** The fake hosted page: pay, or go back, and a delay to see the wait state. */
function checkoutPage(sessionId: string): string {
  return `<!doctype html><meta charset="utf-8"><title>Stand-in for Stripe</title>
<style>body{font:16px system-ui;margin:0;display:grid;place-items:center;height:100vh;background:#f6f9fc}
.card{background:#fff;padding:2rem;border-radius:12px;box-shadow:0 2px 12px rgba(0,0,0,.1);max-width:26rem}
button{font:inherit;padding:.7rem 1.2rem;border-radius:8px;border:0;background:#635bff;color:#fff;cursor:pointer;margin-right:.5rem}
a{color:#635bff}</style>
<div class="card">
<h2>Stand-in for Stripe Checkout</h2>
<p>Session <code>${sessionId}</code>. Nothing here is real and no money moves.</p>
<p>Plan <code>${pending.get(sessionId)?.plan ?? "single"}</code>${pending.get(sessionId)?.plan !== "single" ? ` for <input id="email" value="${pending.get(sessionId)?.email ?? "buyer@example.com"}" style="font:inherit;padding:.3rem;border:1px solid #ccc;border-radius:6px">` : ""}</p>
<p><button onclick="pay(0)">Pay now</button>
<button onclick="pay(6000)" style="background:#8a84ff">Pay, but confirm 6s late</button></p>
<p><button onclick="pay(0,true)" style="background:#b7791f">Pay and close this tab instead of returning</button></p>
<p><a href="#" onclick="cancel();return false">Cancel</a></p>
<p id="msg"></p>
</div>
<script>
async function pay(delay, dontReturn) {
  document.getElementById('msg').textContent = 'Paid. Sending the webhook' + (delay ? ' in ' + (delay/1000) + 's' : '') + '…';
  const box = document.getElementById('email');
  const url = '/dev/pay/${sessionId}' + (box ? '?email=' + encodeURIComponent(box.value) : '');
  const r = await fetch(url, { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({ delay_ms: delay }) });
  const j = await r.json();
  if (dontReturn) { document.getElementById('msg').textContent = 'Paid. Now close this tab and open the report link directly.'; return; }
  location.href = j.success_url;
}
async function cancel() { const r = await fetch('/dev/cancel/${sessionId}'); const j = await r.json(); location.href = j.cancel_url; }
</script>`;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", INTERNAL_REQUEST_ORIGIN);

  const page = /^\/dev\/checkout\/(cs_dev_\d+)$/.exec(url.pathname);
  if (page !== null) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(checkoutPage(page[1]!));
    return;
  }

  const pay = /^\/dev\/(pay|cancel)\/(cs_dev_\d+)$/.exec(url.pathname);
  if (pay !== null) {
    const session = pending.get(pay[2]!);
    if (session === undefined) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "no such session" }));
      return;
    }
    if (pay[1] === "cancel") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ cancel_url: `${baseUrl()}/r/${session.analysis_id}` }));
      return;
    }
    let delayMs = 0;
    try {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      delayMs = Number((JSON.parse(Buffer.concat(chunks).toString() || "{}") as { delay_ms?: number }).delay_ms ?? 0);
    } catch {
      delayMs = 0;
    }
    const plan = isPlanId(session.plan) ? session.plan : "single";
    const email = new URL(req.url ?? "/", INTERNAL_REQUEST_ORIGIN).searchParams.get("email") ?? session.email ?? "buyer@example.com";
    const event: CheckoutEvent = {
      id: `evt_dev_${pay[2]}`,
      type: "checkout.session.completed",
      subscription: null,
      session: {
        id: pay[2]!,
        payment_status: "paid",
        amount_total: PLANS[plan].price_cents,
        currency: PLANS[plan].currency,
        analysis_id: session.analysis_id,
        plan,
        email: PLANS[plan].needs_account ? email : null,
        subscription_id: PLANS[plan].kind === "subscription" ? `sub_dev_${pay[2]}` : null,
      },
    };
    const deliver = async (): Promise<void> => {
      const body = JSON.stringify(event);
      // Twice, deliberately: Stripe delivers at least once, and the second
      // delivery must change nothing.
      for (const attempt of [1, 2]) {
        const r = await app.fetch(
          new Request(new URL("/api/stripe/webhook", INTERNAL_REQUEST_ORIGIN), { method: "POST", headers: { "content-type": "application/json", "stripe-signature": SIGNATURE }, body }),
        );
        console.error(`webhook delivery ${attempt}:`, r.status, await r.text());
      }
    };
    if (delayMs > 0) setTimeout(() => void deliver(), delayMs);
    else await deliver();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ success_url: session.success_url }));
    return;
  }

  // Everything else is the real app.
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === "string") headers.set(k, v);
    else if (Array.isArray(v)) headers.set(k, v.join(", "));
  }
  const method = req.method ?? "GET";
  const request = new Request(new URL(req.url ?? "/", INTERNAL_REQUEST_ORIGIN), {
    method,
    headers,
    ...(method === "GET" || method === "HEAD" ? {} : { body: Buffer.concat(chunks) }),
  });
  const response = await app.fetch(request, { ip: req.socket.remoteAddress ?? "127.0.0.1" });
  const out: Record<string, string> = {};
  response.headers.forEach((v, k) => (out[k] = v));
  res.writeHead(response.status, out);
  res.end(Buffer.from(await response.arrayBuffer()));
});

server.listen(port, () => console.log(`dev server with a stand-in Stripe on ${baseUrl()}  db=${dbPath}`));
