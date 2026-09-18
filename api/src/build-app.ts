/**
 * build-app.ts — everything needed to turn environment variables into a
 * running app, with no HTTP server attached.
 *
 * Two hosts use it: the Node server in ./server.ts for local development,
 * and the Next route handlers under site/ for the deployed site. Keeping the
 * wiring here is what makes those two the same app rather than two apps that
 * drift — a setting that only one of them reads is a bug nobody notices
 * until production behaves differently from the machine it was tested on.
 */

import { cacheNamespace, createAnthropicClassifier, createMockClassifier, DEFAULT_MODEL, type Classifier, type Prose } from "@inspectmylease/engine";
import { createApp, type AppDeps } from "./app";
import { createStripeCheckout, type CheckoutClient } from "./checkout";
import { PostgresStore, fromPostgresJs, migrate, type SqlExecutor } from "./postgres-store";
import { PostgresRateLimiter } from "./ratelimit-postgres";
import { DEFAULT_RATE_LIMIT } from "./app";
import type { SqliteStore } from "./sqlite-store";

/** What the app needs of a store, whichever backend is behind it. */
export type Store = SqliteStore | PostgresStore;

/**
 * Postgres when `DATABASE_URL` is set, SQLite otherwise.
 *
 * SQLite is one file on one node, which is exactly what rules out
 * serverless; Postgres is the way off it. Both satisfy the same interfaces
 * and api/test/store-contract.test.ts holds them to the same behaviour, so
 * this is a connection string rather than a rewrite.
 *
 * Each backend, and its driver, is imported only on the branch that uses it.
 * That is not tidiness: a serverless deployment running on Postgres must not
 * load `node:sqlite`, and a local server on SQLite has no reason to pull in a
 * Postgres client. Both imports are dynamic so neither can leak into the
 * other's deployment.
 */
async function chooseStore(): Promise<{ store: Store; mode: string; close: () => void; sql?: SqlExecutor }> {
  const url = process.env["DATABASE_URL"];
  if (url !== undefined && url.trim() !== "") {
    const { default: postgres } = await import("postgres");
    // Supabase's POOLED connection string goes through pgbouncer in
    // transaction mode, which hands a different backend connection to each
    // statement and therefore cannot keep prepared statements between them.
    // Left on, the first query fails with "prepared statement does not
    // exist" — intermittently, under load, which is the worst way to find
    // out. Detected from the connection string rather than configured,
    // because whoever pastes it should not have to know this.
    const pooled = /pooler\.|:6543/.test(url);
    const sql = postgres(url, {
      // Serverless opens connections faster than Postgres likes, and the
      // pooler expects modest per-instance use.
      max: Number(process.env["DATABASE_POOL_MAX"] ?? 5),
      ...(pooled ? { prepare: false } : {}),
    });
    await migrate(fromPostgresJs(sql));
    const exec = fromPostgresJs(sql);
    return { store: new PostgresStore(exec), mode: pooled ? "postgres (pooled)" : "postgres", close: () => void sql.end(), sql: exec };
  }
  // SQLite is a file on a writable disk that stays put between requests.
  // A serverless platform has neither, so falling back to it there produces
  // a read-only-filesystem error from deep inside a route handler — a 500 on
  // every API route while the pages still render, which reads like anything
  // but "the database is not configured".
  if (process.env["VERCEL"] !== undefined || process.env["AWS_LAMBDA_FUNCTION_NAME"] !== undefined) {
    throw new Error(
      "DATABASE_URL is not set. This is a serverless deployment, where the SQLite fallback cannot work: " +
        "there is no writable disk and nothing persists between requests. Set DATABASE_URL to a Postgres " +
        "connection string (Supabase's POOLED one) and redeploy.",
    );
  }

  const [{ SqliteStore }, { mkdirSync }, { dirname }] = await Promise.all([import("./sqlite-store"), import("node:fs"), import("node:path")]);
  const dbPath = process.env["DATABASE_PATH"] ?? "./data/analyses.sqlite";
  mkdirSync(dirname(dbPath), { recursive: true });
  const store = new SqliteStore(dbPath);
  return { store, mode: `sqlite ${dbPath}`, close: () => store.close() };
}

/**
 * Checkout is all-or-nothing: without both the key and the webhook secret,
 * a payment could be taken and never granted. Better to not sell at all
 * than to sell and not deliver, so a half-configured server refuses.
 */
function chooseCheckout(): { checkout: CheckoutClient | undefined; mode: string } {
  const secretKey = process.env["STRIPE_SECRET_KEY"];
  const webhookSecret = process.env["STRIPE_WEBHOOK_SECRET"];
  if (secretKey && webhookSecret) return { checkout: createStripeCheckout({ secretKey, webhookSecret }), mode: secretKey.startsWith("sk_live") ? "stripe live" : "stripe test" };
  if (secretKey || webhookSecret) {
    console.error("STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET must both be set. Checkout is off: a payment with no webhook secret would be taken and never granted.");
    return { checkout: undefined, mode: "off (half configured)" };
  }
  return { checkout: undefined, mode: "off" };
}

/**
 * How much of `X-Forwarded-For` was written by infrastructure we run.
 *
 * Unset means nothing is in front and the header is ignored, which is the
 * right answer for a server run directly and the safe answer for one that
 * is not: a limiter counting every caller as one address is merely blunt,
 * where a limiter counting a header the caller picks is not a limiter.
 *
 * A malformed value stops the server instead of quietly falling back to 0,
 * because the difference is invisible until someone is spending our model
 * budget through it.
 */
function chooseTrustedProxyHops(): number {
  const raw = process.env["TRUSTED_PROXY_HOPS"];
  if (raw === undefined || raw.trim() === "") return 0;
  const hops = Number(raw);
  if (!Number.isInteger(hops) || hops < 0) {
    throw new Error(`TRUSTED_PROXY_HOPS must be a whole number of proxies (0 when none), got ${JSON.stringify(raw)}`);
  }
  return hops;
}

function chooseClassifier(): { classifier: Classifier | null; mode: string; model: string } {
  const mode = process.env["LLM_MODE"];
  const model = process.env["ANTHROPIC_MODEL"] ?? DEFAULT_MODEL;
  if (mode === "mock") return { classifier: createMockClassifier(), mode: "mock", model: "mock" };
  if (mode === "off") return { classifier: null, mode: "pattern-only", model };
  if (process.env["ANTHROPIC_API_KEY"]) return { classifier: createAnthropicClassifier({ model }), mode: "anthropic", model };
  return { classifier: null, mode: "pattern-only (no ANTHROPIC_API_KEY)", model };
}


export interface BuiltApp {
  app: ReturnType<typeof createApp>;
  store: Store;
  /** One line describing how this process is configured, for the boot log. */
  describe: string;
  close: () => void;
}

/**
 * Build the app from the environment.
 *
 * `html` and `sampleReport` are passed in rather than read from disk here,
 * because how a host finds its static files is the one thing that genuinely
 * differs between a Node server and a bundled Next deployment.
 */
export async function buildApp(statics: { html?: string; sampleReport?: string } = {}): Promise<BuiltApp> {
  const { classifier, mode, model } = chooseClassifier();
  const trustedProxyHops = chooseTrustedProxyHops();
  const { checkout, mode: checkoutMode } = chooseCheckout();
  const { store, mode: storeMode, close, sql } = await chooseStore();

  // A shared counter wherever there is a database to share it in. The
  // in-process one counts per instance, which on serverless is per cold
  // start — no limit at all, on a product where every analysis is a model
  // call we pay for.
  let limiter;
  let limiterMode = "in-process";
  if (sql !== undefined) {
    const shared = new PostgresRateLimiter(sql, DEFAULT_RATE_LIMIT);
    await shared.migrate();
    limiter = shared;
    limiterMode = "shared";
  }

  const deps: AppDeps = {
    store,
    classifier,
    entitlements: store.entitlements(),
    auth: store.auth(),
    ...(checkout !== undefined ? { checkout } : {}),
    trustedProxyHops,
    ...(limiter !== undefined ? { limiter } : {}),
    classificationCache: store.classificationCache(),
    cacheNamespace: cacheNamespace(model, "decision"),
    proseCache: store.classificationCache<Prose>(),
    proseCacheNamespace: cacheNamespace(model, "prose"),
    ...(statics.html !== undefined ? { html: statics.html } : {}),
    ...(statics.sampleReport !== undefined ? { sampleReport: statics.sampleReport } : {}),
    log: (msg, extra) => console.error(msg, extra ?? ""),
  };

  return {
    app: createApp(deps),
    store,
    describe: `db=${storeMode}  llm=${mode}  checkout=${checkoutMode}  proxy_hops=${trustedProxyHops}  ratelimit=${limiterMode}`,
    close,
  };
}
