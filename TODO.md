# Pick up here

Last updated 2026-09-18, end of day.

**State:** 659 tests pass (engine 366, api 255, site 38). All three workspaces
typecheck. The Next app builds and runs. `web/index.html` is still the old
front end and is no longer what we are building on — `site/` is.

```bash
# start it
cd site && LLM_MODE=mock DATABASE_PATH=../api/data/demo.sqlite \
  NEXT_PUBLIC_BASE_URL=http://localhost:3001 npx next start -p 3001

# check it
npx tsx scripts/smoke.ts http://localhost:3001     # 13 checks
npm test                                            # all three workspaces
```

---

## What you said you'd bring

- **A logo.** Top-left is a wordmark placeholder in Figtree. Swapping it
  touches one file, `site/app/components/Chrome.tsx`.
- **A Clerk account.** See below — there is a build-order trap.
- **A copy decision.** Options are in `COPY.md`. The live headline is draft
  #3 with #1's subheadline, which is my pick, not a decision.

---

## 1. Clerk keys — and read this before you set them

```
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=
CLERK_SECRET_KEY=
```

**`NEXT_PUBLIC_*` is inlined when `next build` runs, not read at boot.** Set
the keys *first*, then build. A build made without the key will not pick one
up from the environment afterwards. Vercel does this correctly on its own;
locally it will waste your morning.

Without keys the site runs signed out and everything except sign-in works.
That is deliberate, and it is how today's work was verified.

Once the keys are in: sign-up, sign-in and Google should work end to end.
**Nobody has run that path yet** — it is the first thing to test tomorrow.

## 2. Stripe, in test mode, locally

```
stripe listen --forward-to localhost:3001/api/stripe/webhook
```

That prints a webhook secret **different** from the dashboard's. Set it and
`STRIPE_SECRET_KEY`, buy a report with a test card, confirm it unlocks. The
webhook is what grants access — the redirect back grants nothing.

Prices are live at **$4.99 / $9.99 / $14.99** and every plan now requires an
account.

## 3. Supabase

Create the project, copy the **pooled** connection string, set
`DATABASE_URL`. Run locally against it and smoke test before deploying:
`PostgresStore` has only ever run against PGlite, never a real server.

Setting `DATABASE_URL` also switches the rate limiter to the shared
Postgres one automatically. The boot line says which you got
(`ratelimit=shared` or `ratelimit=in-process`).

## 4. Deploy

Vercel, Root Directory **`site`**. Set `DATABASE_URL`, `ANTHROPIC_API_KEY`,
`NEXT_PUBLIC_BASE_URL`, `TRUSTED_PROXY_HOPS=1`, both Clerk keys, both Stripe
keys. Then smoke test the real URL.

`TRUSTED_PROXY_HOPS=1` is not optional there. A Next route handler on Vercel
gets headers, not a socket, so without it every caller shares one rate-limit
bucket.

`NEXT_PUBLIC_BASE_URL` is not optional either: every absolute link is built
from it — the sitemap, Stripe's success and cancel URLs. Unset, payment sends
the reader to localhost and nothing fails loudly. The smoke test checks it
against any non-local host.

---

## Decisions still open

**Prose at unlock is synchronous.** A paying reader waits on about a dozen
model calls, and that has never been timed against the real model. Measure it
on the first real purchase. If it is slow, moving it to the background is one
function — `withProse` in `api/src/app.ts`.

**The Haiku cascade.** Unmeasured against the decision-only prompt. Worth
~$0.15 and it decides whether the free pass gets much cheaper. Irrelevant to
launch; you are on Sonnet either way.

```
cd engine
npx tsx scripts/run-corpus.ts --llm=anthropic --no-cache \
  --out=test/corpus/results-sonnet-decision.json test/corpus/*.pdf
npx tsx scripts/run-corpus.ts --llm=anthropic --no-cache --model=claude-haiku-4-5 \
  --out=test/corpus/results-haiku-decision.json test/corpus/*.pdf
npx tsx scripts/compare-decisions.ts \
  test/corpus/results-sonnet-decision.json test/corpus/results-haiku-decision.json
```

Gate: ≥95% agreement, no band change, no dropped nuclear flag.

---

## Next on my side

1. **Delete the dead auth code**, once Clerk is proven working: `password.ts`,
   the `login_tokens` and `sessions` tables, the magic-link and password
   routes. They are unreachable from the UI now but still in the API. Left in
   deliberately — deleting them before Clerk works would leave no way in.
2. **PDF export.** Never built. The v2 plan has it replacing link-sharing as
   the way to send a report on, which is the whole answer to "reports stop
   being readable by anyone with the link".
3. **The clean-lease and error states** deserve better copy — see the last
   section of `COPY.md`. The scanned-PDF error is already very good and
   should not be touched.
4. `api/test/no-retention.test.ts` is flaky: it snapshots all of `tmpdir()`
   and trips on any concurrent vitest worker's cache. Failed once today,
   passed on re-run.

---

## Things that will bite if forgotten

- **Clerk build order** (above). The single most likely thing to waste time.
- **`/sample` is real.** It is rebuilt with `--llm=anthropic`, costs ~$0.10,
  and the landing page hero is built from that same file. If it is ever
  rebuilt with `--llm=mock`, the hero silently starts showing "mock worst
  case" to everyone. The smoke test checks for exactly this.
- **Goldens.** `npm test` after every `src` change; never `-u` without a
  reviewed reason.
- **Never real API calls in tests.** The offline suite traps `fetch`.
