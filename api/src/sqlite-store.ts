/**
 * sqlite-store.ts — the SQLite backend, for local development.
 *
 * Split out of ./store.ts so that importing the store interfaces does not
 * drag `node:sqlite` onto the request path. That matters for the Supabase
 * move: a Next route handler running on Postgres must not load a database
 * driver it will never use, and `node:sqlite` is experimental besides.
 *
 * Behaviour is held to ./store.ts's interfaces by api/test/store-contract.test.ts,
 * which runs the same cases against this, MemoryStore and PostgresStore.
 */

import { DatabaseSync } from "node:sqlite";
import type { AnalysisResult, Classification, ClassificationCache } from "@inspectmylease/engine";
import type { AuthStore, LoginToken, Session, User } from "./auth";
import type { Entitlement, EntitlementStore, Subscription } from "./entitlements";
import { ACCOUNT_LIST_LIMIT, summarize, type AnalysisRow, type AnalysisStore, type AnalysisSummary } from "./store";

export class SqliteStore implements AnalysisStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS analyses (
        analysis_id    TEXT PRIMARY KEY,
        user_id        TEXT NULL,
        tier           TEXT NOT NULL,
        created_at     TEXT NOT NULL,
        schema_version TEXT NOT NULL,
        result_json    TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS analyses_user_id ON analyses(user_id);

      -- One row per (model + prompt version + rule + clause text). Keyed by
      -- content, so re-uploading the same lease reuses the same decisions and
      -- the score cannot drift (SCHEMA.md §0.2).
      CREATE TABLE IF NOT EXISTS classifications (
        cache_key      TEXT PRIMARY KEY,
        created_at     TEXT NOT NULL,
        classification TEXT NOT NULL
      );

      -- Who paid for which report. Keyed by analysis, never by person:
      -- there are no accounts, and the link is the receipt.
      CREATE TABLE IF NOT EXISTS entitlements (
        analysis_id       TEXT PRIMARY KEY,
        granted_at        TEXT NOT NULL,
        stripe_session_id TEXT NOT NULL,
        amount_cents      INTEGER NOT NULL,
        currency          TEXT NOT NULL
      );

      -- One row per person. An address and nothing else: there is no
      -- password to store and no profile to fill in.
      CREATE TABLE IF NOT EXISTS users (
        user_id       TEXT PRIMARY KEY,
        email         TEXT NOT NULL UNIQUE,
        created_at    TEXT NOT NULL,
        -- Null for an account with no password: one made by an emailed
        -- link, or by a purchase. Those still sign in by email.
        password_hash TEXT NULL
      );

      -- Sign-in links, stored as hashes. The token that was emailed is
      -- never written down, so a copy of this table is not a set of
      -- working links.
      CREATE TABLE IF NOT EXISTS login_tokens (
        token_hash        TEXT PRIMARY KEY,
        email             TEXT NOT NULL,
        created_at        TEXT NOT NULL,
        expires_at        TEXT NOT NULL,
        used_at           TEXT NULL,
        claim_analysis_id TEXT NULL
      );

      -- Live sessions, also stored as hashes, for the same reason.
      CREATE TABLE IF NOT EXISTS sessions (
        session_hash TEXT PRIMARY KEY,
        user_id      TEXT NOT NULL,
        created_at   TEXT NOT NULL,
        expires_at   TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS sessions_user_id ON sessions(user_id);

      -- What is left of a three-report purchase. Keyed to an account,
      -- because a balance has to live with somebody.
      CREATE TABLE IF NOT EXISTS credits (
        user_id    TEXT PRIMARY KEY,
        remaining  INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- A month of unlimited reports. Also keyed to an account. It grants
      -- nothing on its own: it is one of the two ways an entitlement gets
      -- created, and the entitlement is what unlocks a report.
      CREATE TABLE IF NOT EXISTS subscriptions (
        user_id                TEXT PRIMARY KEY,
        stripe_subscription_id TEXT NOT NULL UNIQUE,
        status                 TEXT NOT NULL,
        current_period_end     TEXT NOT NULL,
        updated_at             TEXT NOT NULL
      );

      -- Every Stripe event this server has handled. Stripe delivers at least
      -- once, so the primary key is what stops a redelivery being processed
      -- a second time.
      CREATE TABLE IF NOT EXISTS stripe_events (
        event_id TEXT PRIMARY KEY,
        type     TEXT NOT NULL,
        seen_at  TEXT NOT NULL
      );
    `);
  }

  async put(row: AnalysisRow): Promise<void> {
    this.db
      .prepare("INSERT INTO analyses (analysis_id, user_id, tier, created_at, schema_version, result_json) VALUES (?, ?, ?, ?, ?, ?)")
      .run(row.analysis_id, row.user_id, row.tier, row.created_at, row.result.schema_version, JSON.stringify(row.result));
  }

  async get(analysis_id: string): Promise<AnalysisRow | null> {
    const r = this.db.prepare("SELECT analysis_id, user_id, tier, created_at, result_json FROM analyses WHERE analysis_id = ?").get(analysis_id) as
      | { analysis_id: string; user_id: string | null; tier: string; created_at: string; result_json: string }
      | undefined;
    if (r === undefined) return null;
    return { analysis_id: r.analysis_id, user_id: r.user_id, tier: r.tier, created_at: r.created_at, result: JSON.parse(r.result_json) as AnalysisResult };
  }

  async attachUser(analysis_id: string, user_id: string): Promise<boolean> {
    // The WHERE clause is the rule: an analysis already claimed stays with
    // whoever claimed it.
    const r = this.db.prepare("UPDATE analyses SET user_id = ? WHERE analysis_id = ? AND user_id IS NULL").run(user_id, analysis_id);
    return Number(r.changes) === 1;
  }

  async listByUser(user_id: string, limit = ACCOUNT_LIST_LIMIT): Promise<AnalysisSummary[]> {
    const rows = this.db
      .prepare("SELECT analysis_id, user_id, tier, created_at, result_json FROM analyses WHERE user_id = ? ORDER BY created_at DESC LIMIT ?")
      .all(user_id, limit) as Array<{ analysis_id: string; user_id: string | null; tier: string; created_at: string; result_json: string }>;
    return rows.map((r) => summarize({ analysis_id: r.analysis_id, user_id: r.user_id, tier: r.tier, created_at: r.created_at, result: JSON.parse(r.result_json) as AnalysisResult }));
  }

  /** Sign-in links, sessions and accounts, in the same database file. */
  auth(): AuthStore {
    const db = this.db;
    return {
      async createLoginToken(t: LoginToken): Promise<void> {
        db.prepare("INSERT INTO login_tokens (token_hash, email, created_at, expires_at, used_at, claim_analysis_id) VALUES (?, ?, ?, ?, NULL, ?)").run(
          t.token_hash,
          t.email,
          t.created_at,
          t.expires_at,
          t.claim_analysis_id,
        );
      },
      async consumeLoginToken(token_hash: string, now: string): Promise<LoginToken | null> {
        // Marking used and reading are one statement, so two clicks racing
        // each other cannot both be served. The second gets no row.
        const r = db
          .prepare("UPDATE login_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING token_hash, email, created_at, expires_at, used_at, claim_analysis_id")
          .get(now, token_hash, now) as LoginToken | undefined;
        return r ?? null;
      },
      async userByEmail(email: string): Promise<User | null> {
        const r = db.prepare("SELECT user_id, email, created_at, password_hash FROM users WHERE email = ?").get(email) as User | undefined;
        return r ?? null;
      },
      async createUser(u: User): Promise<void> {
        db.prepare("INSERT INTO users (user_id, email, created_at, password_hash) VALUES (?, ?, ?, ?)").run(u.user_id, u.email, u.created_at, u.password_hash ?? null);
      },
      async setPassword(user_id: string, password_hash: string): Promise<void> {
        db.prepare("UPDATE users SET password_hash = ? WHERE user_id = ?").run(password_hash, user_id);
      },
      async createSession(sess: Session): Promise<void> {
        db.prepare("INSERT INTO sessions (session_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").run(sess.session_hash, sess.user_id, sess.created_at, sess.expires_at);
      },
      async userForSession(session_hash: string, now: string): Promise<User | null> {
        const r = db
          .prepare("SELECT u.user_id, u.email, u.created_at, u.password_hash FROM sessions s JOIN users u ON u.user_id = s.user_id WHERE s.session_hash = ? AND s.expires_at > ?")
          .get(session_hash, now) as User | undefined;
        return r ?? null;
      },
      async deleteSession(session_hash: string): Promise<void> {
        db.prepare("DELETE FROM sessions WHERE session_hash = ?").run(session_hash);
      },
    };
  }

  /** The classification cache backed by the same database file. */
  /**
   * One table serves both passes. Every key already carries its namespace,
   * which pins the model AND which pass asked, so a decision and a piece of
   * prose about the same clause can never collide.
   */
  classificationCache<T = Classification>(): ClassificationCache<T> {
    const db = this.db;
    return {
      async get(key: string): Promise<T | null> {
        const row = db.prepare("SELECT classification FROM classifications WHERE cache_key = ?").get(key) as { classification: string } | undefined;
        return row === undefined ? null : (JSON.parse(row.classification) as T);
      },
      async set(key: string, value: T): Promise<void> {
        db.prepare("INSERT OR REPLACE INTO classifications (cache_key, created_at, classification) VALUES (?, ?, ?)").run(
          key,
          new Date().toISOString(),
          JSON.stringify(value),
        );
      },
    };
  }

  /** Entitlements backed by the same database file. */
  entitlements(): EntitlementStore {
    const db = this.db;
    return {
      async grant(e: Entitlement): Promise<void> {
        // OR IGNORE, not OR REPLACE: a second payment for the same report
        // must not overwrite the record of the first.
        db.prepare("INSERT OR IGNORE INTO entitlements (analysis_id, granted_at, stripe_session_id, amount_cents, currency) VALUES (?, ?, ?, ?, ?)").run(
          e.analysis_id,
          e.granted_at,
          e.stripe_session_id,
          e.amount_cents,
          e.currency,
        );
      },
      async get(analysis_id: string): Promise<Entitlement | null> {
        const r = db.prepare("SELECT analysis_id, granted_at, stripe_session_id, amount_cents, currency FROM entitlements WHERE analysis_id = ?").get(analysis_id) as
          | Entitlement
          | undefined;
        return r ?? null;
      },
      async isPaid(analysis_id: string): Promise<boolean> {
        const r = db.prepare("SELECT 1 AS ok FROM entitlements WHERE analysis_id = ?").get(analysis_id) as { ok: number } | undefined;
        return r !== undefined;
      },
      async addCredits(user_id: string, count: number, at: string): Promise<void> {
        if (count <= 0) return;
        db.prepare(
          "INSERT INTO credits (user_id, remaining, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET remaining = remaining + excluded.remaining, updated_at = excluded.updated_at",
        ).run(user_id, count, at);
      },
      async credits(user_id: string): Promise<number> {
        const r = db.prepare("SELECT remaining FROM credits WHERE user_id = ?").get(user_id) as { remaining: number } | undefined;
        return r?.remaining ?? 0;
      },
      async spendCredit(user_id: string, at: string): Promise<boolean> {
        // The WHERE clause is the check. Two tabs pressing unlock at once
        // cannot both spend the last credit, because only one update lands.
        const r = db.prepare("UPDATE credits SET remaining = remaining - 1, updated_at = ? WHERE user_id = ? AND remaining > 0").run(at, user_id);
        return Number(r.changes) === 1;
      },

      async putSubscription(s: Subscription): Promise<void> {
        db.prepare(
          "INSERT INTO subscriptions (user_id, stripe_subscription_id, status, current_period_end, updated_at) VALUES (?, ?, ?, ?, ?) " +
            "ON CONFLICT(user_id) DO UPDATE SET stripe_subscription_id = excluded.stripe_subscription_id, status = excluded.status, current_period_end = excluded.current_period_end, updated_at = excluded.updated_at",
        ).run(s.user_id, s.stripe_subscription_id, s.status, s.current_period_end, s.updated_at);
      },
      async subscription(user_id: string): Promise<Subscription | null> {
        const r = db.prepare("SELECT user_id, stripe_subscription_id, status, current_period_end, updated_at FROM subscriptions WHERE user_id = ?").get(user_id) as Subscription | undefined;
        return r ?? null;
      },
      async subscriptionByStripeId(id: string): Promise<Subscription | null> {
        const r = db.prepare("SELECT user_id, stripe_subscription_id, status, current_period_end, updated_at FROM subscriptions WHERE stripe_subscription_id = ?").get(id) as Subscription | undefined;
        return r ?? null;
      },

      async markEventSeen(event_id: string, type: string, seen_at: string): Promise<boolean> {
        // The insert either takes (first delivery) or is ignored (a repeat).
        // `changes` is the answer, and it comes from the primary key rather
        // than from a read followed by a write, so two deliveries racing each
        // other cannot both be told they are first.
        const r = db.prepare("INSERT OR IGNORE INTO stripe_events (event_id, type, seen_at) VALUES (?, ?, ?)").run(event_id, type, seen_at);
        return Number(r.changes) === 1;
      },
    };
  }

  close(): void {
    this.db.close();
  }
}
