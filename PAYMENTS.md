# Payments

Three ways to pay, through Stripe Checkout's hosted page rather than
Elements: the hosted page brings Apple Pay and Google Pay with it, which
for someone paying on a phone matters more than matching our fonts.

| Plan | Price | Stripe mode | Needs an account |
|---|---|---|---|
| This report | $7.99 | payment | no |
| Three reports | $14.99 | payment | yes |
| A month of reports | $24.99/month | subscription | yes |

All three live in `lib/pricing.ts`. Nothing else writes a price or a plan
name down, and a test fails if the page does.

## Why two of them need an account

A single report needs nowhere to keep anything: the report's own link is
the receipt and it works forever, signed in or not. The other two do. The
second and third report of a trio have to be held somewhere, and a monthly
renewal is a relationship, not a transaction.

So buying either of those creates an account from the address Stripe
already collected, and emails a sign-in link afterwards. Paying is the
signup. Nobody chooses a password, because there are none.

## The one rule

**Only `checkout.session.completed`, delivered server to server and
signature-checked, grants access.** The browser's return from Stripe is a
URL anyone can type, so it grants nothing. Two consequences fall out of
that, and both are deliberate:

- Someone who closes the tab before Stripe redirects them still gets what
  they paid for. The webhook does not care whether a browser came back.
- There is a gap between paying and the report unlocking. The page says so
  and waits, rather than showing a locked report to someone who just paid.

## What lapses, and what does not

An **entitlement** is what unlocks a report. It is keyed to `analysis_id`,
never to a person, and it is permanent.

Credits and subscriptions do not gate anything. They are the two ways an
entitlement gets created:

- Spending one of a trio writes an entitlement. Deliberate, because it uses
  something up: there is a button.
- A subscriber opening a report writes one automatically. That is what
  unlimited means, and there is no button.

So when a subscription ends, **every report they actually read stays
readable forever**. What they lose is the ability to open new ones. That is
the single most important property here and it has its own test.

## The pieces

| Where | What it does |
|---|---|
| `api/src/checkout.ts` | The only file that imports Stripe. Builds the session; verifies webhook signatures. |
| `api/src/entitlements.ts` | Who paid for what, what is left of a trio, whose month is running, and which events have been handled. |
| `POST /api/checkout` | Creates a session for a plan. Refuses a free, unknown or already-paid report. |
| `POST /api/unlock` | Spends one banked report. Signed-in only. |
| `POST /api/stripe/webhook` | The only writer of entitlements. Idempotent on `event.id`. |
| `GET /api/entitlement/{id}` | Whether that report is unlocked. What the page polls after paying. |

`success_url` and `cancel_url` are built in `api/src/checkout.ts` from
`lib/origin`, so a test payment never redirects to production.

## Running it locally

Checkout is all-or-nothing. Without **both** variables the server refuses to
sell rather than take a payment it could never grant.

```sh
# 1. Your test key, from https://dashboard.stripe.com/test/apikeys
export STRIPE_SECRET_KEY=sk_test_...

# 2. Forward events to the local server. This prints the signing secret.
stripe listen --forward-to localhost:3001/api/stripe/webhook

# 3. In another terminal, with the secret that command printed:
export STRIPE_WEBHOOK_SECRET=whsec_...
cd api && npm run dev
```

The startup line ends with `checkout=stripe test` when both are set,
`checkout=off` when neither is, and `checkout=off (half configured)` with a
loud explanation when only one is.

Test cards: `4242 4242 4242 4242`, any future expiry, any CVC.

### Without a Stripe account at all

`api/src/dev-stripe-server.ts` stands in for Stripe on both sides: it serves
a page where the hosted checkout would be, and posts the webhook Stripe
would post. Everything on our side of the boundary is the real code.

```sh
cd api && npx tsx src/dev-stripe-server.ts
```

Its fake checkout page offers three buttons: pay and return immediately, pay
but confirm six seconds late (which shows the waiting state), and pay then
close the tab without returning. Every payment is delivered **twice**, so the
duplicate path is exercised on every run.

## The two scenarios worth running against the real CLI

Both are covered by automated tests in `api/test/checkout.test.ts`, which run
with no keys and no network. Run them against the real Stripe CLI once before
going live, because the CLI exercises real signatures and real event shapes.

### Duplicate delivery

Stripe delivers at least once. A redelivery must do the work zero more times
and still answer 200, which is what stops the retries.

```sh
# Pay once through the UI, then find the event and send it again:
stripe events list --limit 1
stripe events resend evt_...
```

Expect the first delivery to log `entitlement.granted` and the second to log
`stripe.duplicate_event` and answer `{"received":true,"duplicate":true}`.
`select count(*) from entitlements` does not move.

You can also fire one straight from a fixture, which is faster but does not
carry a real `analysis_id`:

```sh
stripe trigger checkout.session.completed
```

That one is expected to be ignored with `no analysis_id` — the fixture is not
one of our sessions. Seeing that in the log is the correct outcome, not a bug.

### Closed tab before the redirect

The reader pays and closes the tab. Nothing ever hits `success_url`.

1. Start a checkout from a report page and reach Stripe's hosted page.
2. Pay with the test card.
3. Close the tab the moment the card is accepted, before the redirect.
4. Open `/r/{id}` fresh, in a private window, with no cookies.

The report is unlocked. If it is not, the webhook did not arrive: check the
`stripe listen` terminal, not the browser.

## Going live

- Create the webhook endpoint in the dashboard at
  `https://<your domain>/api/stripe/webhook`, subscribed to
  `checkout.session.completed` **and** `customer.subscription.updated` and
  `customer.subscription.deleted`. Without the subscription events a
  cancelled month keeps opening reports. Its signing secret is a
  **different value** from the CLI's.
- Set `NEXT_PUBLIC_BASE_URL` to the production origin. The return URLs come
  from it, so an unset value in production sends payers to localhost.
- Swap `sk_test_` for `sk_live_`.

## What is deliberately not built

- **No refunds path.** A refund in the dashboard does not revoke the
  entitlement. Someone would have to delete the row by hand.
- **No cancel button.** Cancelling happens in Stripe's own portal or by
  emailing you. There is no settings page to put one on.
- **No proration or plan switching.** Someone who buys a trio and then
  subscribes has both: three banked reports and a month.
- **No receipt email from us.** Stripe sends its own.
- **No accounts.** Losing the link means losing the report. That is the cost
  of having nothing to sign into, and it is a real cost.
