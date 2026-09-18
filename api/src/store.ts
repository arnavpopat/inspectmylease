/**
 * store.ts — persistence for AnalysisResult rows.
 *
 * One row per analysis, keyed by `analysis_id`. `user_id` and `tier` exist
 * from day one and are unused: every row today has `user_id: null` and
 * `tier: "free"`. The lease itself is never stored; the row holds only the
 * AnalysisResult JSON (whose excerpts are at most 400 chars per flag by
 * schema).
 *
 * This module holds the interfaces and the in-memory implementation, and is
 * deliberately free of `node:sqlite`. It sits on the request path, and a
 * serverless runtime must not load a database driver it is not using — which
 * is the whole reason the Supabase move is happening. The backends live next
 * door: ./sqlite-store.ts for local development, ./postgres-store.ts for
 * everywhere else.
 */

import type { AnalysisResult, Classification, ClassificationCache } from "@inspectmylease/engine";
import type { AuthStore, LoginToken, Session, User } from "./auth";
import type { Entitlement, EntitlementStore, Subscription } from "./entitlements";

export interface AnalysisRow {
  analysis_id: string;
  user_id: string | null;
  tier: string;
  created_at: string;
  result: AnalysisResult;
}

/** One line per past analysis on the signed-in list. Never the lease. */
export interface AnalysisSummary {
  analysis_id: string;
  created_at: string;
  overall: number;
  band: string;
  finding_count: number;
}

export interface AnalysisStore {
  put(row: AnalysisRow): Promise<void>;
  get(analysis_id: string): Promise<AnalysisRow | null>;
  /**
   * Attaches an existing analysis to an account.
   *
   * Only ever fills an empty `user_id`: an analysis already claimed by
   * someone stays theirs, so knowing a link cannot take a report off the
   * person who ran it. Returns whether this call did the attaching.
   */
  attachUser?(analysis_id: string, user_id: string): Promise<boolean>;
  /** The signed-in list, newest first. Summaries only. */
  listByUser?(user_id: string, limit?: number): Promise<AnalysisSummary[]>;
}

/** How many past analyses the signed-in list shows. */
export const ACCOUNT_LIST_LIMIT = 100;

/** The one-line summary the account list shows for a stored analysis. */
export function summarize(row: AnalysisRow): AnalysisSummary {
  return {
    analysis_id: row.analysis_id,
    created_at: row.created_at,
    overall: row.result.score.overall,
    band: row.result.score.band,
    // Each kind of problem once, the way the report and the counts show it.
    finding_count: new Set(row.result.flags.map((f) => f.rule_id)).size,
  };
}

export const DEFAULT_TIER = "free";

export class MemoryStore implements AnalysisStore {
  readonly rows = new Map<string, string>();
  async put(row: AnalysisRow): Promise<void> {
    this.rows.set(row.analysis_id, JSON.stringify(row));
  }
  async get(analysis_id: string): Promise<AnalysisRow | null> {
    const raw = this.rows.get(analysis_id);
    return raw === undefined ? null : (JSON.parse(raw) as AnalysisRow);
  }
  async attachUser(analysis_id: string, user_id: string): Promise<boolean> {
    const row = await this.get(analysis_id);
    if (row === null || row.user_id !== null) return false;
    this.rows.set(analysis_id, JSON.stringify({ ...row, user_id }));
    return true;
  }
  async listByUser(user_id: string, limit = ACCOUNT_LIST_LIMIT): Promise<AnalysisSummary[]> {
    return [...this.rows.values()]
      .map((raw) => JSON.parse(raw) as AnalysisRow)
      .filter((r) => r.user_id === user_id)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, limit)
      .map(summarize);
  }
}
