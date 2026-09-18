/**
 * The storage contract, written down once and run against every backend.
 *
 * The migration replaces SQLite with Postgres, and the interfaces in
 * store.ts / auth.ts / entitlements.ts are the whole seam. Everything here
 * is behaviour a new implementation could plausibly get wrong while still
 * typechecking — "grant twice keeps the first record", "a redelivered event
 * is seen once", "two tabs cannot spend the same last credit". Those are
 * paid in money if they break.
 *
 * Add `PostgresStore` to the tables below and it either conforms or it does
 * not; nothing else needs to be written to find out.
 */
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { MemoryStore, summarize, type AnalysisRow, type AnalysisStore } from "../src/store";
import { SqliteStore } from "../src/sqlite-store";
import { PostgresStore, fromPglite, migrate } from "../src/postgres-store";
import type { AuthStore } from "../src/auth";
import type { EntitlementStore } from "../src/entitlements";

/**
 * A real Postgres, in-process, per call. PGlite is the actual engine, so
 * `ON CONFLICT`, `RETURNING` and row counts behave here exactly as they will
 * on Supabase — which is the whole point, because the contracts that matter
 * most below are properties of Postgres rather than of our code.
 */
async function postgres(): Promise<PostgresStore> {
  const db = new PGlite();
  const sql = fromPglite(db as unknown as Parameters<typeof fromPglite>[0]);
  await migrate(sql);
  return new PostgresStore(sql);
}

// Three flags, two distinct rules: the summary must count rules, not flags.
const RESULT = (overall: number) => ({ schema_version: "1", score: { overall, band: "negotiate" }, flags: [{ rule_id: "DISP_JURY_WAIVER" }, { rule_id: "DISP_JURY_WAIVER" }, { rule_id: "ENTRY_NO_NOTICE" }] });

const row = (id: string, over: Partial<AnalysisRow> = {}): AnalysisRow =>
  ({ analysis_id: id, user_id: null, tier: "free", created_at: "2026-09-17T10:00:00.000Z", result: RESULT(40), ...over }) as AnalysisRow;

// ---------------------------------------------------------------------------

const analysisBackends: [string, () => AnalysisStore | Promise<AnalysisStore>][] = [
  ["MemoryStore", () => new MemoryStore()],
  ["SqliteStore", () => new SqliteStore(":memory:")],
  ["PostgresStore", () => postgres()],
];

describe.each(analysisBackends)("AnalysisStore contract: %s", (_name, make) => {
  it("round-trips a row and returns null for one it does not have", async () => {
    const s = await make();
    await s.put(row("a"));
    expect((await s.get("a"))?.analysis_id).toBe("a");
    expect(await s.get("nope")).toBeNull();
  });

  it("attaches an analysis to an account exactly once", async () => {
    const s = await make();
    await s.put(row("a"));
    expect(await s.attachUser!("a", "usr_1")).toBe(true);
    // Already claimed: knowing the link must not take the report off its owner.
    expect(await s.attachUser!("a", "usr_2")).toBe(false);
    expect((await s.get("a"))?.user_id).toBe("usr_1");
    expect(await s.attachUser!("missing", "usr_1")).toBe(false);
  });

  it("lists one account's analyses newest first, and nobody else's", async () => {
    const s = await make();
    await s.put(row("old", { user_id: "usr_1", created_at: "2026-09-01T00:00:00.000Z" }));
    await s.put(row("new", { user_id: "usr_1", created_at: "2026-09-10T00:00:00.000Z" }));
    await s.put(row("theirs", { user_id: "usr_2" }));
    expect((await s.listByUser!("usr_1")).map((x) => x.analysis_id)).toEqual(["new", "old"]);
    expect(await s.listByUser!("usr_1", 1)).toHaveLength(1);
    expect(await s.listByUser!("nobody")).toEqual([]);
  });

  it("summarises a row by distinct rule, the way the counts do", async () => {
    const s = await make();
    await s.put(row("a", { user_id: "usr_1" }));
    // Three flags, two rules: the list must agree with the report.
    expect((await s.listByUser!("usr_1"))[0]).toMatchObject({ overall: 40, finding_count: 2 });
    expect(summarize(row("a")).finding_count).toBe(2);
  });
});

// ---------------------------------------------------------------------------

const entitlementBackends: [string, () => EntitlementStore | Promise<EntitlementStore>][] = [
  ["SqliteStore", () => new SqliteStore(":memory:").entitlements()],
  ["PostgresStore", async () => (await postgres()).entitlements()],
];

describe.each(entitlementBackends)("EntitlementStore contract: %s", (_name, make) => {
  const paid = { analysis_id: "a", granted_at: "2026-09-17T10:00:00.000Z", stripe_session_id: "cs_1", amount_cents: 799, currency: "usd" };

  it("records a payment and reports it paid", async () => {
    const e = await make();
    expect(await e.isPaid("a")).toBe(false);
    await e.grant(paid);
    expect(await e.isPaid("a")).toBe(true);
    expect(await e.get("a")).toMatchObject({ stripe_session_id: "cs_1", amount_cents: 799 });
  });

  it("keeps the first payment's record when the same report is granted twice", async () => {
    const e = await make();
    await e.grant(paid);
    await e.grant({ ...paid, stripe_session_id: "cs_2", amount_cents: 1 });
    // Not an error, and not an overwrite: the first payment is what happened.
    expect(await e.get("a")).toMatchObject({ stripe_session_id: "cs_1", amount_cents: 799 });
  });

  it("sees a Stripe event once, however many times it is delivered", async () => {
    const e = await make();
    expect(await e.markEventSeen("evt_1", "checkout.session.completed", "2026-09-17T10:00:00.000Z")).toBe(true);
    expect(await e.markEventSeen("evt_1", "checkout.session.completed", "2026-09-17T10:00:01.000Z")).toBe(false);
    expect(await e.markEventSeen("evt_2", "checkout.session.completed", "2026-09-17T10:00:02.000Z")).toBe(true);
  });

  it("adds, counts and spends credits, and refuses to spend what is not there", async () => {
    const e = await make();
    const at = "2026-09-17T10:00:00.000Z";
    expect(await e.credits("usr_1")).toBe(0);
    expect(await e.spendCredit("usr_1", at)).toBe(false);

    await e.addCredits("usr_1", 3, at);
    expect(await e.credits("usr_1")).toBe(3);
    expect(await e.spendCredit("usr_1", at)).toBe(true);
    expect(await e.credits("usr_1")).toBe(2);
  });

  it("never spends the same last credit twice", async () => {
    const e = await make();
    const at = "2026-09-17T10:00:00.000Z";
    await e.addCredits("usr_1", 1, at);
    // Checking and decrementing must be one operation, or two tabs both win.
    const [a, b] = await Promise.all([e.spendCredit("usr_1", at), e.spendCredit("usr_1", at)]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(await e.credits("usr_1")).toBe(0);
  });
});

// ---------------------------------------------------------------------------

const authBackends: [string, () => AuthStore | Promise<AuthStore>][] = [
  ["SqliteStore", () => new SqliteStore(":memory:").auth()],
  ["PostgresStore", async () => (await postgres()).auth()],
];

describe.each(authBackends)("AuthStore contract: %s", (_name, make) => {
  const NOW = "2026-09-17T10:00:00.000Z";
  const LATER = "2026-09-17T11:00:00.000Z";
  const user = { user_id: "usr_1", email: "a@example.com", created_at: NOW, password_hash: null };

  it("creates a user and finds them by address", async () => {
    const a = await make();
    expect(await a.userByEmail("a@example.com")).toBeNull();
    await a.createUser(user);
    expect((await a.userByEmail("a@example.com"))?.user_id).toBe("usr_1");
  });

  it("sets a password on an account that had none", async () => {
    const a = await make();
    await a.createUser(user);
    await a.setPassword("usr_1", "scrypt$...");
    expect((await a.userByEmail("a@example.com"))?.password_hash).toBe("scrypt$...");
  });

  it("consumes a login link exactly once", async () => {
    const a = await make();
    await a.createUser(user);
    await a.createLoginToken({ token_hash: "h1", email: "a@example.com", created_at: NOW, expires_at: LATER, used_at: null, claim_analysis_id: null });
    expect(await a.consumeLoginToken("h1", NOW)).not.toBeNull();
    // Two clicks on the same emailed link must not both let someone in.
    expect(await a.consumeLoginToken("h1", NOW)).toBeNull();
  });

  it("refuses an expired or unknown login link", async () => {
    const a = await make();
    await a.createLoginToken({ token_hash: "h2", email: "a@example.com", created_at: NOW, expires_at: NOW, used_at: null, claim_analysis_id: null });
    expect(await a.consumeLoginToken("h2", LATER)).toBeNull();
    expect(await a.consumeLoginToken("never-issued", NOW)).toBeNull();
  });

  it("resolves a live session, and stops resolving an expired or deleted one", async () => {
    const a = await make();
    await a.createUser(user);
    await a.createSession({ session_hash: "s1", user_id: "usr_1", created_at: NOW, expires_at: LATER });
    expect((await a.userForSession("s1", NOW))?.user_id).toBe("usr_1");
    expect(await a.userForSession("s1", LATER)).toBeNull();
    expect(await a.userForSession("unknown", NOW)).toBeNull();

    await a.deleteSession("s1");
    expect(await a.userForSession("s1", NOW)).toBeNull();
  });
});
