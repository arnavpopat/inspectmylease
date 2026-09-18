/**
 * The shared counter.
 *
 * Run against PGlite, which is real Postgres, because the guarantees being
 * tested are Postgres's: that a single statement decides, and that two
 * requests racing cannot both be told they are under the limit. A mock would
 * agree with whatever this file claimed.
 *
 * The reason any of this exists: the in-memory limiter counts per process,
 * and on serverless that means per instance, which is no limit at all. Every
 * request it wrongly allows is a model call we pay for.
 */
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { PostgresRateLimiter } from "../src/ratelimit-postgres";
import { fromPglite, type SqlExecutor } from "../src/postgres-store";

let sql: SqlExecutor;
let now = 1_000_000;

async function limiter(max = 3, windowMs = 60_000): Promise<PostgresRateLimiter> {
  const l = new PostgresRateLimiter(sql, { max, windowMs }, { now: () => now, random: () => 1 });
  await l.migrate();
  return l;
}

beforeEach(async () => {
  sql = fromPglite(new PGlite() as unknown as Parameters<typeof fromPglite>[0]);
  now = 1_000_000;
});

describe("counting", () => {
  it("allows up to the limit, then refuses", async () => {
    const l = await limiter(3);
    for (let i = 0; i < 3; i++) expect((await l.check("ip")).allowed, `call ${i}`).toBe(true);
    expect(await l.check("ip")).toMatchObject({ allowed: false, remaining: 0 });
  });

  it("counts each caller separately", async () => {
    const l = await limiter(1);
    expect((await l.check("a")).allowed).toBe(true);
    expect((await l.check("b")).allowed).toBe(true);
    expect((await l.check("a")).allowed).toBe(false);
  });

  it("reports what is left", async () => {
    const l = await limiter(3);
    expect((await l.check("ip")).remaining).toBe(2);
    expect((await l.check("ip")).remaining).toBe(1);
    expect((await l.check("ip")).remaining).toBe(0);
  });

  it("forgets hits once the window has passed", async () => {
    const l = await limiter(1, 60_000);
    expect((await l.check("ip")).allowed).toBe(true);
    expect((await l.check("ip")).allowed).toBe(false);
    now += 60_001;
    expect((await l.check("ip")).allowed).toBe(true);
  });

  it("says when to come back, counting from the oldest hit", async () => {
    const l = await limiter(1, 60_000);
    await l.check("ip");
    now += 20_000;
    expect(await l.check("ip")).toMatchObject({ allowed: false, retryAfterSeconds: 40 });
  });
});

describe("the guarantees that need a real database", () => {
  it("does not let a refused request extend its own penalty", async () => {
    // A rejected call records nothing, so hammering the endpoint cannot push
    // the window further out than the requests that were actually served.
    const l = await limiter(1, 60_000);
    await l.check("ip");
    now += 10_000;
    for (let i = 0; i < 5; i++) await l.check("ip");
    now += 50_001; // 60s past the ONE hit that counted
    expect((await l.check("ip")).allowed).toBe(true);
  });

  it("lets exactly one of several concurrent callers through the last slot", async () => {
    const l = await limiter(2, 60_000);
    await l.check("ip");
    // Four at once for one remaining slot. Reading the count and acting on
    // it are one statement, so only one can win.
    const results = await Promise.all([l.check("ip"), l.check("ip"), l.check("ip"), l.check("ip")]);
    expect(results.filter((r) => r.allowed)).toHaveLength(1);
  });

  it("survives a shared table with many callers in it", async () => {
    const l = await limiter(2, 60_000);
    for (let i = 0; i < 40; i++) await l.check(`ip-${i}`);
    expect((await l.check("ip-7")).allowed).toBe(true);
    expect((await l.check("ip-7")).allowed).toBe(false);
  });
});

describe("housekeeping", () => {
  it("clears expired rows when it sweeps, and never lets that decide a request", async () => {
    const always = new PostgresRateLimiter(sql, { max: 5, windowMs: 1000 }, { now: () => now, random: () => 0, pruneEvery: 1 });
    await always.migrate();
    await always.check("ip");
    now += 5000;
    expect((await always.check("ip")).allowed).toBe(true);
    const rows = await sql.query<{ n: string }>("SELECT count(*)::int AS n FROM rate_hits", []);
    // The expired hit is gone; only the one just made remains.
    expect(Number(rows[0]!.n)).toBe(1);
  });
});
