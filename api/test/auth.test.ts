/**
 * Signing in with an email link.
 *
 * The properties worth holding onto:
 *
 *   - Reading a report never depends on being signed in. `/r/{id}` works
 *     the same either way, forever.
 *   - The link is single-use and short-lived, and what we store is a hash,
 *     so a copy of the database is not a set of working links.
 *   - Asking for a link says the same thing whether or not that address has
 *     an account, so this route cannot be used to ask who has one.
 *   - The session cookie is host-only. No `Domain`, ever.
 *   - Claiming an analysis attaches one that already exists and never takes
 *     one away from whoever ran it.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createMockClassifier, isGated, type AnalysisResult } from "@inspectmylease/engine";
import { createApp, type AnalyzeEnvelope, type ApiError } from "../src/app";
import { LINK_TTL_MS, MemoryAuth, SESSION_COOKIE, hashToken, magicLink, normalizeEmail, readSessionCookie, sessionCookie, type Mailer } from "../src/auth";
import { MemoryStore, type AnalysisSummary } from "../src/store";
import { SqliteStore } from "../src/sqlite-store";

const HOSTILE = readFileSync(new URL("../../engine/test/fixtures/hostile-lease.txt", import.meta.url), "utf8");
const BASE = "http://test.local";
const CONTEXT = { lease_type: "direct", monthly_rent_cents: 240000 };

/** Collects what would have been emailed, and pulls the token back out. */
function outbox() {
  const sent: Array<{ to: string; text: string }> = [];
  const mailer: Mailer = {
    async send({ to, text }) {
      sent.push({ to, text });
    },
  };
  return {
    mailer,
    sent,
    lastLink(): string {
      const text = sent[sent.length - 1]!.text;
      return /\S+\/auth\/callback\?token=\S+/.exec(text)![0];
    },
    lastToken(): string {
      return new URL(this.lastLink()).searchParams.get("token")!;
    },
  };
}

function makeApp(over: Partial<Parameters<typeof createApp>[0]> = {}) {
  const store = new MemoryStore();
  const auth = new MemoryAuth();
  const mail = outbox();
  const app = createApp({ store, classifier: createMockClassifier(), auth, mailer: mail.mailer, ...over });
  return { app, store, auth, mail };
}

const post = (a: ReturnType<typeof createApp>, path: string, body: unknown, headers: Record<string, string> = {}, ip = "5.5.5.5") =>
  a.fetch(new Request(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }), { ip });

const follow = (a: ReturnType<typeof createApp>, token: string) =>
  a.fetch(new Request(`${BASE}/auth/callback?token=${encodeURIComponent(token)}`), { ip: "5.5.5.5" });

/** The cookie value a Set-Cookie header hands the browser. */
function cookieValue(res: Response): string {
  const header = res.headers.get("set-cookie")!;
  return header.slice(header.indexOf("=") + 1, header.indexOf(";"));
}
const asBrowser = (cookie: string): Record<string, string> => ({ cookie: `${SESSION_COOKIE}=${cookie}` });

async function analyzed(a: ReturnType<typeof createApp>, headers: Record<string, string> = {}, ip = "5.5.5.5"): Promise<string> {
  const res = await a.fetch(
    new Request(`${BASE}/api/analyze`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ text: HOSTILE, context: CONTEXT }) }),
    { ip },
  );
  return ((await res.json()) as AnalyzeEnvelope).analysis.analysis_id;
}

describe("asking for a link", () => {
  it("emails one, and says nothing about whether that address is known", async () => {
    const { app, mail, auth } = makeApp();
    const first = await post(app, "/api/auth/request", { email: "Reader@Example.com" });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ sent: true });
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toBe("reader@example.com"); // normalized for lookup
    expect(mail.lastLink()).toContain("/auth/callback?token=");

    // Sign in, so the address now has an account, and ask again.
    await follow(app, mail.lastToken());
    expect(auth.users.size).toBe(1);
    const second = await post(app, "/api/auth/request", { email: "reader@example.com" }, {}, "5.5.5.6");
    expect(second.status).toBe(first.status);
    expect(await second.json()).toEqual({ sent: true });
  });

  it("creates no account, so a typo leaves nothing behind", async () => {
    const { app, auth } = makeApp();
    await post(app, "/api/auth/request", { email: "typo@exmaple.com" });
    expect(auth.users.size).toBe(0);
    expect(auth.tokens.size).toBe(1);
  });

  it("stores a hash, never the token that was emailed", async () => {
    const { app, auth, mail } = makeApp();
    await post(app, "/api/auth/request", { email: "reader@example.com" });
    const token = mail.lastToken();
    const stored = [...auth.tokens.keys()];
    expect(stored).toHaveLength(1);
    expect(stored[0]).not.toBe(token);
    expect(stored[0]).toBe(hashToken(token));
    expect(JSON.stringify([...auth.tokens.values()])).not.toContain(token);
  });

  it("refuses something that is not an address, without emailing anyone", async () => {
    const { app, mail } = makeApp();
    for (const email of ["", "nope", "a@b", "@example.com", "two@@example.com"]) {
      expect((await post(app, "/api/auth/request", { email })).status, email).toBe(400);
    }
    expect((await post(app, "/api/auth/request", {})).status).toBe(400);
    expect(mail.sent).toHaveLength(0);
  });

  it("is rate limited, so it cannot be used to mailbomb someone", async () => {
    const { app } = makeApp({ rateLimit: { max: 3, windowMs: 60_000 } });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await post(app, "/api/auth/request", { email: "reader@example.com" }, {}, "5.5.5.9")).status);
    expect(statuses.filter((x) => x === 429).length).toBeGreaterThan(0);
  });

  it("says so plainly when signing in is not switched on", async () => {
    const app = createApp({ store: new MemoryStore(), classifier: createMockClassifier() });
    const res = await post(app, "/api/auth/request", { email: "reader@example.com" });
    expect(res.status).toBe(503);
    expect(((await res.json()) as ApiError).error.hint).toMatch(/report is still at its own link/);
  });
});

describe("clicking the link", () => {
  it("signs you in, redirects to the list, and leaves the token out of the address bar", async () => {
    const { app, mail, auth } = makeApp();
    await post(app, "/api/auth/request", { email: "reader@example.com" });
    const res = await follow(app, mail.lastToken());
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/account");
    expect(res.headers.get("location")).not.toContain("token");
    expect(auth.users.size).toBe(1);

    const account = await app.fetch(new Request(`${BASE}/api/account`, { headers: asBrowser(cookieValue(res)) }));
    expect(account.status).toBe(200);
    expect((await account.json()) as { signed_in: boolean; email: string }).toMatchObject({ signed_in: true, email: "reader@example.com" });
  });

  it("works once: a second click signs nobody in", async () => {
    const { app, mail } = makeApp();
    await post(app, "/api/auth/request", { email: "reader@example.com" });
    const token = mail.lastToken();
    expect((await follow(app, token)).headers.get("location")).toBe("/account");
    const again = await follow(app, token);
    expect(again.headers.get("location")).toBe("/?signin=expired");
    expect(again.headers.get("set-cookie")).toBeNull();
  });

  it("refuses an expired link, a forged one, and a missing one, all the same way", async () => {
    const clock = { t: Date.parse("2026-09-16T08:00:00.000Z") };
    const { app, mail } = makeApp({ now: () => clock.t });
    await post(app, "/api/auth/request", { email: "reader@example.com" });
    const token = mail.lastToken();
    clock.t += LINK_TTL_MS + 1000;

    for (const t of [token, "forged-token", ""]) {
      const res = await follow(app, t);
      expect(res.headers.get("location"), t).toMatch(/^\/\?signin=(expired|invalid)$/);
      expect(res.headers.get("set-cookie"), t).toBeNull();
    }
  });

  it("signs the same person back in later without making a second account", async () => {
    const { app, mail, auth } = makeApp();
    await post(app, "/api/auth/request", { email: "reader@example.com" });
    await follow(app, mail.lastToken());
    await post(app, "/api/auth/request", { email: "READER@example.com " }, {}, "5.5.5.7");
    await follow(app, mail.lastToken());
    expect(auth.users.size).toBe(1);
  });
});

describe("the session cookie", () => {
  it("is host-only: no Domain attribute, so no subdomain ever receives it", async () => {
    const { app, mail } = makeApp();
    await post(app, "/api/auth/request", { email: "reader@example.com" });
    const header = (await follow(app, mail.lastToken())).headers.get("set-cookie")!;
    expect(header.toLowerCase()).not.toContain("domain=");
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax"); // the link arrives from an email client
    expect(header).toContain("Path=/");
    // And nothing in the source sets one either. Comments are stripped
    // first, because the comment that explains this rule names the
    // attribute it forbids.
    const code = readFileSync(new URL("../src/auth.ts", import.meta.url), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(code).not.toMatch(/Domain\s*=/i);
    expect(code).toContain("SameSite=Lax");
  });

  it("stores a hash of the session, not the session itself", async () => {
    const { app, mail, auth } = makeApp();
    await post(app, "/api/auth/request", { email: "reader@example.com" });
    const cookie = cookieValue(await follow(app, mail.lastToken()));
    expect([...auth.sessions.keys()][0]).toBe(hashToken(cookie));
    expect(JSON.stringify([...auth.sessions.values()])).not.toContain(cookie);
  });

  it("a made-up cookie is nobody", async () => {
    const { app } = makeApp();
    const res = await app.fetch(new Request(`${BASE}/api/account`, { headers: asBrowser("not-a-real-session") }));
    expect(res.status).toBe(401);
    expect((await res.json()) as { signed_in: boolean }).toMatchObject({ signed_in: false });
  });

  it("signing out ends the session and clears the cookie", async () => {
    const { app, mail, auth } = makeApp();
    await post(app, "/api/auth/request", { email: "reader@example.com" });
    const cookie = cookieValue(await follow(app, mail.lastToken()));

    const out = await post(app, "/api/auth/signout", {}, asBrowser(cookie));
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(auth.sessions.size).toBe(0);
    expect((await app.fetch(new Request(`${BASE}/api/account`, { headers: asBrowser(cookie) }))).status).toBe(401);
  });

  it("is read back out of a header full of other cookies", () => {
    const req = new Request(BASE, { headers: { cookie: `_ga=GA1.1.x; ${SESSION_COOKIE}=abc123; other=1` } });
    expect(readSessionCookie(req)).toBe("abc123");
    expect(readSessionCookie(new Request(BASE, { headers: { cookie: "_ga=1" } }))).toBeNull();
    expect(readSessionCookie(new Request(BASE))).toBeNull();
  });
});

describe("claiming the analysis you were looking at", () => {
  it("attaches it to the new account when the link is clicked", async () => {
    const { app, store, mail } = makeApp();
    const id = await analyzed(app);
    expect((await store.get(id))!.user_id).toBeNull();

    await post(app, "/api/auth/request", { email: "reader@example.com", claim_analysis_id: id });
    const res = await follow(app, mail.lastToken());
    const row = (await store.get(id))!;
    expect(row.user_id).not.toBeNull();

    const account = await app.fetch(new Request(`${BASE}/api/account`, { headers: asBrowser(cookieValue(res)) }));
    const body = (await account.json()) as { analyses: AnalysisSummary[] };
    expect(body.analyses.map((a) => a.analysis_id)).toContain(id);
    // Summaries only: the list never carries the report.
    expect(JSON.stringify(body)).not.toContain("plain_english");
    expect(JSON.stringify(body)).not.toContain("excerpt");
    expect(body.analyses[0]!.finding_count).toBeGreaterThan(0);
  });

  it("never takes an analysis away from whoever already has it", async () => {
    const { app, store, mail } = makeApp();
    const id = await analyzed(app);
    await post(app, "/api/auth/request", { email: "first@example.com", claim_analysis_id: id });
    await follow(app, mail.lastToken());
    const owner = (await store.get(id))!.user_id;

    // Somebody else with the link tries to claim the same report.
    await post(app, "/api/auth/request", { email: "second@example.com", claim_analysis_id: id }, {}, "5.5.5.8");
    const second = await follow(app, mail.lastToken());
    expect((await store.get(id))!.user_id).toBe(owner);

    const account = await app.fetch(new Request(`${BASE}/api/account`, { headers: asBrowser(cookieValue(second)) }));
    expect(((await account.json()) as { analyses: AnalysisSummary[] }).analyses).toEqual([]);
  });

  it("ignores a claim for an analysis that does not exist, and still signs you in", async () => {
    const { app, mail } = makeApp();
    await post(app, "/api/auth/request", { email: "reader@example.com", claim_analysis_id: "01a0a943-ca07-7dd7-8f68-8e4590763a2b" });
    const res = await follow(app, mail.lastToken());
    expect(res.headers.get("location")).toBe("/account");
  });

  it("puts a signed-in reader's later analyses on the list without claiming each one", async () => {
    const { app, mail } = makeApp();
    await post(app, "/api/auth/request", { email: "reader@example.com" });
    const cookie = cookieValue(await follow(app, mail.lastToken()));

    const id = await analyzed(app, asBrowser(cookie), "5.5.5.10");
    const account = await app.fetch(new Request(`${BASE}/api/account`, { headers: asBrowser(cookie) }));
    expect(((await account.json()) as { analyses: AnalysisSummary[] }).analyses.map((a) => a.analysis_id)).toEqual([id]);
  });
});

describe("a report does not need an account, and never will", () => {
  it("reads the same signed in, signed out, and with somebody else's session", async () => {
    const { app, mail } = makeApp();
    const id = await analyzed(app);
    await post(app, "/api/auth/request", { email: "owner@example.com", claim_analysis_id: id });
    const owner = cookieValue(await follow(app, mail.lastToken()));
    await post(app, "/api/auth/request", { email: "stranger@example.com" }, {}, "5.5.5.11");
    const stranger = cookieValue(await follow(app, mail.lastToken()));

    const bodies: string[] = [];
    for (const headers of [{}, asBrowser(owner), asBrowser(stranger)]) {
      const res = await app.fetch(new Request(`${BASE}/r/${id}`, { headers: { accept: "application/json", ...headers } }));
      expect(res.status).toBe(200);
      const body = (await res.json()) as AnalyzeEnvelope;
      expect(isGated(body.analysis)).toBe(true); // signing in unlocks nothing
      bodies.push(JSON.stringify(body.analysis));
    }
    expect(new Set(bodies).size).toBe(1);
  });

  it("owning a report does not unlock it: only paying does", async () => {
    const { app, mail } = makeApp();
    const id = await analyzed(app);
    await post(app, "/api/auth/request", { email: "owner@example.com", claim_analysis_id: id });
    const owner = cookieValue(await follow(app, mail.lastToken()));
    const res = await app.fetch(new Request(`${BASE}/r/${id}`, { headers: { accept: "application/json", ...asBrowser(owner) } }));
    const body = (await res.json()) as AnalyzeEnvelope;
    expect(isGated(body.analysis)).toBe(true);
    expect(body.meta.purchasable).toBe(true);
  });
});

describe("the link itself", () => {
  it("is built from the configured origin, like every other link we emit", () => {
    // The origin is whatever lib/origin resolved; the path and the token
    // are ours. origin.test.ts asserts the file names no host of its own.
    const token = "abc";
    expect(magicLink(token)).toBe(`${new URL(magicLink(token)).origin}/auth/callback?token=abc`);
    expect(readFileSync(new URL("../src/auth.ts", import.meta.url), "utf8")).toContain('from "../../lib/origin"');
  });

  it("normalizes an address for lookup without guessing at provider rules", () => {
    expect(normalizeEmail("  Reader@Example.COM ")).toBe("reader@example.com");
    // Dots and +tags are left alone: stripping them merges different people
    // on providers that treat them as significant.
    expect(normalizeEmail("a.b+tag@example.com")).toBe("a.b+tag@example.com");
  });
});

describe("in the database", () => {
  it("survives a restart, and a session outlives the process that made it", async () => {
    const store = new SqliteStore(":memory:");
    const mail = outbox();
    const app = createApp({ store, classifier: createMockClassifier(), auth: store.auth(), mailer: mail.mailer });
    const id = await analyzed(app);
    await post(app, "/api/auth/request", { email: "reader@example.com", claim_analysis_id: id });
    const cookie = cookieValue(await follow(app, mail.lastToken()));

    // A second app over the same database, as a restarted server would be.
    const restarted = createApp({ store, classifier: null, auth: store.auth() });
    const account = await restarted.fetch(new Request(`${BASE}/api/account`, { headers: asBrowser(cookie) }));
    expect(account.status).toBe(200);
    expect(((await account.json()) as { analyses: AnalysisSummary[] }).analyses.map((a) => a.analysis_id)).toEqual([id]);
    store.close();
  });

  it("consumes a token once even when two clicks race", async () => {
    const store = new SqliteStore(":memory:");
    const auth = store.auth();
    const hash = hashToken("t");
    await auth.createLoginToken({ token_hash: hash, email: "a@example.com", created_at: "2026-01-01T00:00:00.000Z", expires_at: "2099-01-01T00:00:00.000Z", used_at: null, claim_analysis_id: null });
    const both = await Promise.all([auth.consumeLoginToken(hash, "2026-01-02T00:00:00.000Z"), auth.consumeLoginToken(hash, "2026-01-02T00:00:00.000Z")]);
    expect(both.filter((x) => x !== null)).toHaveLength(1);
    store.close();
  });
});

describe("the cookie builder", () => {
  it("never sets Domain, whatever it is handed", () => {
    for (const value of ["abc", "a;b=c", ""]) {
      expect(sessionCookie(value, 60).toLowerCase()).not.toContain("domain=");
    }
  });
});
