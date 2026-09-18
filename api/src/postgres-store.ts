/**
 * postgres-store.ts — the storage layer on Postgres, for the Supabase move.
 *
 * `node:sqlite` is what rules out serverless: one node, one file, an
 * experimental API. This is the same data under the same interfaces, so the
 * app above it does not change — `api/test/store-contract.test.ts` is the
 * proof, and it runs against both backends.
 *
 * Everything goes through `SqlExecutor` rather than a client library, for
 * one reason: the contract suite can then drive this exact code with PGlite
 * (Postgres compiled to WASM, in-process) and check the things that actually
 * matter — that only one of two racing tabs spends the last credit, that a
 * redelivered Stripe event is seen once, that a second payment does not
 * overwrite the record of the first. Those are money bugs, and a mock cannot
 * find them because they are properties of Postgres, not of our code.
 *
 * Timestamps are TEXT holding ISO-8601 UTC, exactly as in SQLite, so the
 * `expires_at > $2` comparisons stay string comparisons and mean the same
 * thing in both. The report is TEXT rather than jsonb for the same reason:
 * jsonb normalises key order, and the stored result is something we hand
 * back verbatim.
 */

import type { AnalysisResult, Classification, ClassificationCache } from "@inspectmylease/engine";
import type { AuthStore, LoginToken, Session, User } from "./auth";
import type { Entitlement, EntitlementStore, Subscription } from "./entitlements";
import { ACCOUNT_LIST_LIMIT, summarize, type AnalysisRow, type AnalysisStore, type AnalysisSummary } from "./store";

/**
 * The one thing this file needs from a database: run parameterised SQL,
 * get rows back. Adapters for the real client and for PGlite are below.
 */
export interface SqlExecutor {
  query<T = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<T[]>;
  /**
   * Several statements at once, for the schema. Optional because not every
   * client separates it from `query`; when it is missing the schema goes
   * through `query` instead.
   */
  exec?(text: string): Promise<void>;
}

/**
 * The schema, mirroring the SQLite one column for column.
 *
 * `IF NOT EXISTS` throughout so applying it twice is harmless — on Supabase
 * this runs as a migration, and in tests it runs per database.
 */
export const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS analyses (
    analysis_id    TEXT PRIMARY KEY,
    user_id        TEXT NULL,
    tier           TEXT NOT NULL,
    created_at     TEXT NOT NULL,
    schema_version TEXT NOT NULL,
    result_json    TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS analyses_user_id ON analyses(user_id);

  CREATE TABLE IF NOT EXISTS classifications (
    cache_key      TEXT PRIMARY KEY,
    created_at     TEXT NOT NULL,
    classification TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS entitlements (
    analysis_id       TEXT PRIMARY KEY,
    granted_at        TEXT NOT NULL,
    stripe_session_id TEXT NOT NULL,
    amount_cents      INTEGER NOT NULL,
    currency          TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    user_id       TEXT PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE,
    created_at    TEXT NOT NULL,
    password_hash TEXT NULL
  );

  CREATE TABLE IF NOT EXISTS login_tokens (
    token_hash        TEXT PRIMARY KEY,
    email             TEXT NOT NULL,
    created_at        TEXT NOT NULL,
    expires_at        TEXT NOT NULL,
    used_at           TEXT NULL,
    claim_analysis_id TEXT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    session_hash TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    expires_at   TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_user_id ON sessions(user_id);

  CREATE TABLE IF NOT EXISTS credits (
    user_id    TEXT PRIMARY KEY,
    remaining  INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS subscriptions (
    user_id                TEXT PRIMARY KEY,
    stripe_subscription_id TEXT NOT NULL UNIQUE,
    status                 TEXT NOT NULL,
    current_period_end     TEXT NOT NULL,
    updated_at             TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS stripe_events (
    event_id TEXT PRIMARY KEY,
    type     TEXT NOT NULL,
    seen_at  TEXT NOT NULL
  );
`;

/** Applies the schema. Safe to run on every boot and on every deploy. */
export async function migrate(sql: SqlExecutor): Promise<void> {
  if (sql.exec !== undefined) await sql.exec(SCHEMA_SQL);
  else await sql.query(SCHEMA_SQL);
}

// ---------------------------------------------------------------------------
// Adapters
// ---------------------------------------------------------------------------

/** The `postgres` (porsager) client, which is what runs against Supabase. */
export interface PostgresJs {
  unsafe(text: string, params?: readonly unknown[]): PromiseLike<unknown>;
}

export const fromPostgresJs = (sql: PostgresJs): SqlExecutor => ({
  async query<T>(text: string, params: readonly unknown[] = []): Promise<T[]> {
    return (await sql.unsafe(text, params)) as T[];
  },
  async exec(text: string): Promise<void> {
    await sql.unsafe(text);
  },
});

/**
 * PGlite — Postgres compiled to WASM, in-process. Used by the contract
 * suite, so the same SQL that will run on Supabase is what gets tested.
 */
export interface Pglite {
  query<T>(text: string, params?: readonly unknown[]): Promise<{ rows: T[] }>;
  exec(text: string): Promise<unknown>;
}

export const fromPglite = (db: Pglite): SqlExecutor => ({
  async query<T>(text: string, params: readonly unknown[] = []): Promise<T[]> {
    return (await db.query<T>(text, params)).rows;
  },
  async exec(text: string): Promise<void> {
    await db.exec(text);
  },
});

const rowToAnalysis = (r: { analysis_id: string; user_id: string | null; tier: string; created_at: string; result_json: string }): AnalysisRow => ({
  analysis_id: r.analysis_id,
  user_id: r.user_id,
  tier: r.tier,
  created_at: r.created_at,
  result: JSON.parse(r.result_json) as AnalysisResult,
});

const SELECT_ANALYSIS = "SELECT analysis_id, user_id, tier, created_at, result_json FROM analyses";
const SELECT_USER = "SELECT user_id, email, created_at, password_hash FROM users";

export class PostgresStore implements AnalysisStore {
  constructor(private readonly sql: SqlExecutor) {}

  async put(row: AnalysisRow): Promise<void> {
    await this.sql.query("INSERT INTO analyses (analysis_id, user_id, tier, created_at, schema_version, result_json) VALUES ($1, $2, $3, $4, $5, $6)", [
      row.analysis_id,
      row.user_id,
      row.tier,
      row.created_at,
      row.result.schema_version,
      JSON.stringify(row.result),
    ]);
  }

  async get(analysis_id: string): Promise<AnalysisRow | null> {
    const rows = await this.sql.query<Parameters<typeof rowToAnalysis>[0]>(`${SELECT_ANALYSIS} WHERE analysis_id = $1`, [analysis_id]);
    return rows[0] === undefined ? null : rowToAnalysis(rows[0]);
  }

  async attachUser(analysis_id: string, user_id: string): Promise<boolean> {
    // The WHERE clause is the rule: an analysis already claimed stays with
    // whoever claimed it. RETURNING is how many rows that actually matched.
    const rows = await this.sql.query("UPDATE analyses SET user_id = $1 WHERE analysis_id = $2 AND user_id IS NULL RETURNING analysis_id", [user_id, analysis_id]);
    return rows.length === 1;
  }

  async listByUser(user_id: string, limit = ACCOUNT_LIST_LIMIT): Promise<AnalysisSummary[]> {
    const rows = await this.sql.query<Parameters<typeof rowToAnalysis>[0]>(`${SELECT_ANALYSIS} WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`, [user_id, limit]);
    return rows.map((r) => summarize(rowToAnalysis(r)));
  }

  /**
   * One table serves both classification passes. Every key already carries
   * its namespace, which pins the model and which pass asked, so a decision
   * and a piece of prose about the same clause cannot collide.
   */
  classificationCache<T = Classification>(): ClassificationCache<T> {
    const sql = this.sql;
    return {
      async get(key: string): Promise<T | null> {
        const rows = await sql.query<{ classification: string }>("SELECT classification FROM classifications WHERE cache_key = $1", [key]);
        return rows[0] === undefined ? null : (JSON.parse(rows[0].classification) as T);
      },
      async set(key: string, value: T): Promise<void> {
        await sql.query(
          "INSERT INTO classifications (cache_key, created_at, classification) VALUES ($1, $2, $3) " +
            "ON CONFLICT (cache_key) DO UPDATE SET created_at = EXCLUDED.created_at, classification = EXCLUDED.classification",
          [key, new Date().toISOString(), JSON.stringify(value)],
        );
      },
    };
  }

  auth(): AuthStore {
    const sql = this.sql;
    return {
      async createLoginToken(t: LoginToken): Promise<void> {
        await sql.query("INSERT INTO login_tokens (token_hash, email, created_at, expires_at, used_at, claim_analysis_id) VALUES ($1, $2, $3, $4, NULL, $5)", [
          t.token_hash,
          t.email,
          t.created_at,
          t.expires_at,
          t.claim_analysis_id,
        ]);
      },
      async consumeLoginToken(token_hash: string, now: string): Promise<LoginToken | null> {
        // Marking used and reading are one statement, so two clicks racing
        // each other cannot both be served. The second matches no row.
        const rows = await sql.query<LoginToken>(
          "UPDATE login_tokens SET used_at = $1 WHERE token_hash = $2 AND used_at IS NULL AND expires_at > $3 " +
            "RETURNING token_hash, email, created_at, expires_at, used_at, claim_analysis_id",
          [now, token_hash, now],
        );
        return rows[0] ?? null;
      },
      async userByEmail(email: string): Promise<User | null> {
        const rows = await sql.query<User>(`${SELECT_USER} WHERE email = $1`, [email]);
        return rows[0] ?? null;
      },
      async createUser(u: User): Promise<void> {
        await sql.query("INSERT INTO users (user_id, email, created_at, password_hash) VALUES ($1, $2, $3, $4)", [u.user_id, u.email, u.created_at, u.password_hash ?? null]);
      },
      async setPassword(user_id: string, password_hash: string): Promise<void> {
        await sql.query("UPDATE users SET password_hash = $1 WHERE user_id = $2", [password_hash, user_id]);
      },
      async createSession(s: Session): Promise<void> {
        await sql.query("INSERT INTO sessions (session_hash, user_id, created_at, expires_at) VALUES ($1, $2, $3, $4)", [s.session_hash, s.user_id, s.created_at, s.expires_at]);
      },
      async userForSession(session_hash: string, now: string): Promise<User | null> {
        const rows = await sql.query<User>(
          "SELECT u.user_id, u.email, u.created_at, u.password_hash FROM sessions s JOIN users u ON u.user_id = s.user_id WHERE s.session_hash = $1 AND s.expires_at > $2",
          [session_hash, now],
        );
        return rows[0] ?? null;
      },
      async deleteSession(session_hash: string): Promise<void> {
        await sql.query("DELETE FROM sessions WHERE session_hash = $1", [session_hash]);
      },
    };
  }

  entitlements(): EntitlementStore {
    const sql = this.sql;
    return {
      async grant(e: Entitlement): Promise<void> {
        // DO NOTHING, not DO UPDATE: a second payment for the same report
        // must not overwrite the record of the first.
        await sql.query("INSERT INTO entitlements (analysis_id, granted_at, stripe_session_id, amount_cents, currency) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (analysis_id) DO NOTHING", [
          e.analysis_id,
          e.granted_at,
          e.stripe_session_id,
          e.amount_cents,
          e.currency,
        ]);
      },
      async get(analysis_id: string): Promise<Entitlement | null> {
        const rows = await sql.query<Entitlement>("SELECT analysis_id, granted_at, stripe_session_id, amount_cents, currency FROM entitlements WHERE analysis_id = $1", [analysis_id]);
        return rows[0] ?? null;
      },
      async isPaid(analysis_id: string): Promise<boolean> {
        const rows = await sql.query("SELECT 1 AS ok FROM entitlements WHERE analysis_id = $1", [analysis_id]);
        return rows.length > 0;
      },
      async addCredits(user_id: string, count: number, at: string): Promise<void> {
        if (count <= 0) return;
        await sql.query(
          "INSERT INTO credits (user_id, remaining, updated_at) VALUES ($1, $2, $3) " +
            "ON CONFLICT (user_id) DO UPDATE SET remaining = credits.remaining + EXCLUDED.remaining, updated_at = EXCLUDED.updated_at",
          [user_id, count, at],
        );
      },
      async credits(user_id: string): Promise<number> {
        const rows = await sql.query<{ remaining: number }>("SELECT remaining FROM credits WHERE user_id = $1", [user_id]);
        return rows[0] === undefined ? 0 : Number(rows[0].remaining);
      },
      async spendCredit(user_id: string, at: string): Promise<boolean> {
        // The WHERE clause is the check. Two tabs pressing unlock at once
        // cannot both spend the last credit, because only one update lands.
        const rows = await sql.query("UPDATE credits SET remaining = remaining - 1, updated_at = $1 WHERE user_id = $2 AND remaining > 0 RETURNING user_id", [at, user_id]);
        return rows.length === 1;
      },

      async putSubscription(s: Subscription): Promise<void> {
        await sql.query(
          "INSERT INTO subscriptions (user_id, stripe_subscription_id, status, current_period_end, updated_at) VALUES ($1, $2, $3, $4, $5) " +
            "ON CONFLICT (user_id) DO UPDATE SET stripe_subscription_id = EXCLUDED.stripe_subscription_id, status = EXCLUDED.status, " +
            "current_period_end = EXCLUDED.current_period_end, updated_at = EXCLUDED.updated_at",
          [s.user_id, s.stripe_subscription_id, s.status, s.current_period_end, s.updated_at],
        );
      },
      async subscription(user_id: string): Promise<Subscription | null> {
        const rows = await sql.query<Subscription>("SELECT user_id, stripe_subscription_id, status, current_period_end, updated_at FROM subscriptions WHERE user_id = $1", [user_id]);
        return rows[0] ?? null;
      },
      async subscriptionByStripeId(id: string): Promise<Subscription | null> {
        const rows = await sql.query<Subscription>("SELECT user_id, stripe_subscription_id, status, current_period_end, updated_at FROM subscriptions WHERE stripe_subscription_id = $1", [id]);
        return rows[0] ?? null;
      },

      async markEventSeen(event_id: string, type: string, seen_at: string): Promise<boolean> {
        // The insert either takes (first delivery) or is ignored (a repeat),
        // and RETURNING is the answer. It comes from the primary key rather
        // than a read followed by a write, so two deliveries racing each
        // other cannot both be told they are first.
        const rows = await sql.query("INSERT INTO stripe_events (event_id, type, seen_at) VALUES ($1, $2, $3) ON CONFLICT (event_id) DO NOTHING RETURNING event_id", [event_id, type, seen_at]);
        return rows.length === 1;
      },
    };
  }
}
