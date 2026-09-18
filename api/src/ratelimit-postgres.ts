/**
 * ratelimit-postgres.ts — one counter, shared by every instance.
 *
 * The in-memory limiter is correct in one process and meaningless across
 * several: each serverless instance keeps its own counters and a cold start
 * empties them, so the limit is whatever the last instance happened to
 * remember. On a product where every analysis is a model call we pay for,
 * that is not a security nicety — it is the difference between a bill and an
 * open tab.
 *
 * One statement does the whole decision, so two requests racing cannot both
 * be told they are under the limit. A rejected request records nothing,
 * matching the in-memory behaviour: being refused must not extend your own
 * penalty.
 */

import type { SqlExecutor } from "./postgres-store";
import type { RateLimitConfig, RateLimitDecision, RateLimiter } from "./ratelimit";

export const RATE_LIMIT_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS rate_hits (
    bucket TEXT   NOT NULL,
    at     BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS rate_hits_bucket_at ON rate_hits (bucket, at);
`;

/**
 * Count the live hits, insert one only if that count is under the limit, and
 * report both — in a single statement, so the count cannot go stale between
 * reading it and acting on it.
 */
const DECIDE = `
  WITH live AS (
    SELECT count(*)::int AS used, min(at) AS oldest
    FROM rate_hits WHERE bucket = $1 AND at > $2
  ), inserted AS (
    INSERT INTO rate_hits (bucket, at)
    SELECT $1, $3 FROM live WHERE live.used < $4
    RETURNING 1
  )
  SELECT live.used, live.oldest, (SELECT count(*)::int FROM inserted) AS added FROM live
`;

/** Rows older than the window are dead weight; clear them now and then. */
const PRUNE = `DELETE FROM rate_hits WHERE at <= $1`;

export interface PostgresRateLimiterOptions {
  /**
   * Roughly one call in this many also clears expired rows. Sweeping on
   * every request would double the write load to save a table that is
   * already small; never sweeping would let it grow without end.
   */
  pruneEvery?: number;
  now?: () => number;
  random?: () => number;
}

export class PostgresRateLimiter implements RateLimiter {
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly pruneEvery: number;

  constructor(
    private readonly sql: SqlExecutor,
    private readonly config: RateLimitConfig,
    options: PostgresRateLimiterOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.pruneEvery = options.pruneEvery ?? 50;
  }

  /** Creates the table. Safe to run on every boot. */
  async migrate(): Promise<void> {
    if (this.sql.exec !== undefined) await this.sql.exec(RATE_LIMIT_SCHEMA_SQL);
    else await this.sql.query(RATE_LIMIT_SCHEMA_SQL);
  }

  async check(key: string): Promise<RateLimitDecision> {
    const t = this.now();
    const cutoff = t - this.config.windowMs;

    const rows = await this.sql.query<{ used: number; oldest: string | number | null; added: number }>(DECIDE, [key, cutoff, t, this.config.max]);
    const row = rows[0];
    // No row at all should not be possible, but a limiter that throws is a
    // limiter that takes the site down. Fail open on the request, not the page.
    if (row === undefined) return { allowed: true, remaining: 0, retryAfterSeconds: 0 };

    const used = Number(row.used);
    const allowed = Number(row.added) === 1;

    if (this.random() < 1 / this.pruneEvery) {
      // Housekeeping must never decide a request. A failure here is silent.
      await this.sql.query(PRUNE, [cutoff]).catch(() => []);
    }

    if (allowed) return { allowed: true, remaining: Math.max(0, this.config.max - (used + 1)), retryAfterSeconds: 0 };

    const oldest = row.oldest === null ? t : Number(row.oldest);
    return { allowed: false, remaining: 0, retryAfterSeconds: Math.max(1, Math.ceil((oldest + this.config.windowMs - t) / 1000)) };
  }
}
