/**
 * Accounts with a password.
 *
 * The properties worth holding onto:
 *
 *   - What is stored is a scrypt hash with its own salt and cost, never the
 *     password. A copy of the database is not a list of passwords.
 *   - Logging in answers the same way, and takes about as long, whether the
 *     password was wrong or the address has no account at all.
 *   - An account made by an emailed link or by a purchase has no password
 *     yet, and a stranger cannot set one on it.
 *   - None of it is required to read a report.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createMockClassifier, isGated } from "@inspectmylease/engine";
import { createApp, type AnalyzeEnvelope, type ApiError } from "../src/app";
import { MemoryAuth, SESSION_COOKIE, type Mailer } from "../src/auth";
import { MIN_PASSWORD_LENGTH, checkPassword, hashPassword, needsRehash, verifyPassword } from "../src/password";
import { MemoryStore } from "../src/store";
import { SqliteStore } from "../src/sqlite-store";

const HOSTILE = readFileSync(new URL("../../engine/test/fixtures/hostile-lease.txt", import.meta.url), "utf8");
const BASE = "http://test.local";
const GOOD = "harbour pencil lantern";

function harness() {
  const store = new MemoryStore();
  const auth = new MemoryAuth();
  const sent: Array<{ to: string; text: string }> = [];
  const mailer: Mailer = { async send(m) { sent.push(m); } };
  const app = createApp({ store, classifier: createMockClassifier(), auth, mailer });
  return { app, store, auth, sent };
}
const post = (a: ReturnType<typeof createApp>, path: string, body: unknown, headers: Record<string, string> = {}, ip = "6.6.6.6") =>
  a.fetch(new Request(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }), { ip });
const cookieValue = (res: Response): string => {
  const h = res.headers.get("set-cookie")!;
  return h.slice(h.indexOf("=") + 1, h.indexOf(";"));
};
const asBrowser = (c: string): Record<string, string> => ({ cookie: `${SESSION_COOKIE}=${c}` });

async function analyzed(a: ReturnType<typeof createApp>, ip = "6.6.6.6"): Promise<string> {
  const res = await a.fetch(
    new Request(`${BASE}/api/analyze`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: HOSTILE, context: {} }) }),
    { ip },
  );
  return ((await res.json()) as AnalyzeEnvelope).analysis.analysis_id;
}

describe("hashing", () => {
  it("never stores the password, and a hash carries its own salt and cost", async () => {
    const hash = await hashPassword(GOOD);
    expect(hash).not.toContain(GOOD);
    expect(hash.split("$")).toHaveLength(6);
    expect(hash.startsWith("scrypt$")).toBe(true);
    // The same password twice gives different hashes, because the salt differs.
    expect(await hashPassword(GOOD)).not.toBe(hash);
  });

  it("verifies the right password and refuses everything else", async () => {
    const hash = await hashPassword(GOOD);
    expect(await verifyPassword(GOOD, hash)).toBe(true);
    for (const wrong of ["harbour pencil lantern ", "Harbour pencil lantern", "", "harbour pencil lanter"]) {
      expect(await verifyPassword(wrong, hash), JSON.stringify(wrong)).toBe(false);
    }
  });

  it("refuses a corrupted hash rather than throwing", async () => {
    for (const bad of ["", "nonsense", "scrypt$x$8$1$aa$bb", "bcrypt$1$2$3$4$5", "scrypt$32768$8$1$$"]) {
      expect(await verifyPassword(GOOD, bad), bad).toBe(false);
    }
  });

  it("notices a hash made with weaker settings than we now use", async () => {
    expect(needsRehash(await hashPassword(GOOD))).toBe(false);
    expect(needsRehash("scrypt$16384$8$1$aaaa$bbbb")).toBe(true);
    expect(needsRehash("garbage")).toBe(true);
  });
});

describe("what a password may be", () => {
  it("asks for length and nothing else", () => {
    expect(checkPassword(GOOD, "reader@example.com")).toBeNull();
    // No composition rules: a long plain phrase is fine.
    expect(checkPassword("the quiet blue door", "reader@example.com")).toBeNull();
    expect(checkPassword("a".repeat(MIN_PASSWORD_LENGTH), "reader@example.com")).toBeNull();
  });

  it("refuses one too short to be worth having", () => {
    const problem = checkPassword("short", "reader@example.com");
    expect(problem?.code).toBe("too_short");
    expect(problem?.message).toContain(String(MIN_PASSWORD_LENGTH));
    // The message says what to do, not just what is wrong.
    expect(problem?.message).toMatch(/ordinary words/);
  });

  it("refuses the handful a stranger would guess first", () => {
    expect(checkPassword("password123", "reader@example.com")?.code).toBe("too_common");
    expect(checkPassword("PASSWORD123", "reader@example.com")?.code).toBe("too_common");
  });

  it("refuses the email address itself", () => {
    expect(checkPassword("reader-reader", "reader@example.com")?.code).toBe("contains_email");
    // A short local part is not enough to trip it.
    expect(checkPassword("about the town", "ab@example.com")).toBeNull();
  });

  it("refuses one long enough to be a denial of service", () => {
    expect(checkPassword("x".repeat(5000), "reader@example.com")?.code).toBe("too_long");
  });
});

describe("creating an account", () => {
  it("signs you in and brings the report you were reading", async () => {
    const h = harness();
    const id = await analyzed(h.app);
    const res = await post(h.app, "/api/auth/signup", { email: "Reader@Example.com", password: GOOD, claim_analysis_id: id });
    expect(res.status).toBe(200);
    expect((await res.json()) as { signed_in: boolean }).toMatchObject({ signed_in: true, email: "reader@example.com" });

    const cookie = cookieValue(res);
    const account = await h.app.fetch(new Request(`${BASE}/api/account`, { headers: asBrowser(cookie) }));
    const body = (await account.json()) as { analyses: Array<{ analysis_id: string }>; has_password: boolean };
    expect(body.analyses.map((a) => a.analysis_id)).toContain(id);
    expect(body.has_password).toBe(true);
  });

  it("stores a hash, never the password", async () => {
    const h = harness();
    await post(h.app, "/api/auth/signup", { email: "reader@example.com", password: GOOD });
    const stored = JSON.stringify([...h.auth.users.values()]);
    expect(stored).not.toContain(GOOD);
    expect(stored).toContain("scrypt$");
  });

  it("refuses a password that would not survive a guess", async () => {
    const h = harness();
    const res = await post(h.app, "/api/auth/signup", { email: "reader@example.com", password: "short" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as ApiError).error.code).toBe("too_short");
    expect(h.auth.users.size).toBe(0);
  });

  it("says plainly when the address already has one, and says what to do", async () => {
    const h = harness();
    await post(h.app, "/api/auth/signup", { email: "reader@example.com", password: GOOD });
    const again = await post(h.app, "/api/auth/signup", { email: "reader@example.com", password: "a different one entirely" }, {}, "6.6.6.7");
    expect(again.status).toBe(409);
    const body = (await again.json()) as ApiError;
    expect(body.error.code).toBe("already_registered");
    expect(body.error.hint).toMatch(/Log in instead/);
    // And the original password still works, so this cannot be used to reset one.
    const login = await post(h.app, "/api/auth/login", { email: "reader@example.com", password: GOOD }, {}, "6.6.6.8");
    expect(login.status).toBe(200);
  });

  it("cannot take over an account made by an emailed link or a purchase", async () => {
    const h = harness();
    // An account with no password yet.
    await h.auth.createUser({ user_id: "usr_bought", email: "buyer@example.com", created_at: "2026-01-01T00:00:00.000Z" });
    const res = await post(h.app, "/api/auth/signup", { email: "buyer@example.com", password: GOOD });
    expect(res.status).toBe(409);
    expect(((await res.json()) as ApiError).error.hint).toMatch(/emailed link/);
    expect(h.auth.users.get("usr_bought")!.password_hash ?? null).toBeNull();
  });
});

describe("logging in", () => {
  it("works with the right password", async () => {
    const h = harness();
    await post(h.app, "/api/auth/signup", { email: "reader@example.com", password: GOOD });
    const res = await post(h.app, "/api/auth/login", { email: "READER@example.com ", password: GOOD }, {}, "6.6.6.7");
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toContain(SESSION_COOKIE);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("answers the same for a wrong password and for no account at all", async () => {
    const h = harness();
    await post(h.app, "/api/auth/signup", { email: "reader@example.com", password: GOOD });

    const wrong = await post(h.app, "/api/auth/login", { email: "reader@example.com", password: "not the password" }, {}, "6.6.6.7");
    const unknown = await post(h.app, "/api/auth/login", { email: "nobody@example.com", password: "not the password" }, {}, "6.6.6.8");

    expect(wrong.status).toBe(unknown.status);
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toEqual(await unknown.json());
    expect(wrong.headers.get("set-cookie")).toBeNull();
    expect(unknown.headers.get("set-cookie")).toBeNull();
  });

  it("takes about as long either way, so the timing does not tell either", async () => {
    const h = harness();
    await post(h.app, "/api/auth/signup", { email: "reader@example.com", password: GOOD });
    const time = async (email: string): Promise<number> => {
      const started = performance.now();
      await post(h.app, "/api/auth/login", { email, password: "not the password" }, {}, "6.6.6.9");
      return performance.now() - started;
    };
    const known = await time("reader@example.com");
    const unknown = await time("nobody@example.com");
    // Generous, because a test machine is noisy. The point is that the
    // unknown address is not answered near-instantly.
    expect(unknown).toBeGreaterThan(known / 4);
  });

  it("is rate limited, so a password cannot be guessed at speed", async () => {
    const store = new MemoryStore();
    const app = createApp({ store, classifier: null, auth: new MemoryAuth(), rateLimit: { max: 4, windowMs: 60_000 } });
    await post(app, "/api/auth/signup", { email: "reader@example.com", password: GOOD }, {}, "6.6.6.1");
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) statuses.push((await post(app, "/api/auth/login", { email: "reader@example.com", password: `guess ${i}` }, {}, "6.6.6.2")).status);
    expect(statuses).toContain(429);
  });

  it("refuses an account that has no password rather than letting anyone in", async () => {
    const h = harness();
    await h.auth.createUser({ user_id: "usr_link", email: "link@example.com", created_at: "2026-01-01T00:00:00.000Z" });
    for (const password of ["", " ", "anything at all"]) {
      const res = await post(h.app, "/api/auth/login", { email: "link@example.com", password }, {}, "6.6.6.7");
      expect(res.status, JSON.stringify(password)).not.toBe(200);
    }
  });
});

describe("setting a password later", () => {
  it("lets an account made by a link add one", async () => {
    const h = harness();
    await h.auth.createUser({ user_id: "usr_link", email: "link@example.com", created_at: "2026-01-01T00:00:00.000Z" });
    await h.auth.createSession({ session_hash: "", user_id: "usr_link", created_at: "2026-01-01T00:00:00.000Z", expires_at: "2099-01-01T00:00:00.000Z" });
    // Sign in the supported way, by email.
    await post(h.app, "/api/auth/request", { email: "link@example.com" });
    const token = new URL(/\S+\/auth\/callback\?token=\S+/.exec(h.sent[h.sent.length - 1]!.text)![0]).searchParams.get("token")!;
    const cookie = cookieValue(await h.app.fetch(new Request(`${BASE}/auth/callback?token=${encodeURIComponent(token)}`)));

    const res = await post(h.app, "/api/auth/password", { password: GOOD }, asBrowser(cookie));
    expect(res.status).toBe(200);
    expect((await post(h.app, "/api/auth/login", { email: "link@example.com", password: GOOD }, {}, "6.6.6.7")).status).toBe(200);
  });

  it("makes an account that already has one prove it knows the old one", async () => {
    const h = harness();
    const cookie = cookieValue(await post(h.app, "/api/auth/signup", { email: "reader@example.com", password: GOOD }));
    expect((await post(h.app, "/api/auth/password", { password: "a whole new phrase" }, asBrowser(cookie))).status).toBe(401);
    expect((await post(h.app, "/api/auth/password", { password: "a whole new phrase", current_password: "wrong" }, asBrowser(cookie))).status).toBe(401);
    expect((await post(h.app, "/api/auth/password", { password: "a whole new phrase", current_password: GOOD }, asBrowser(cookie))).status).toBe(200);
  });

  it("is refused to someone who is not signed in", async () => {
    const h = harness();
    expect((await post(h.app, "/api/auth/password", { password: GOOD })).status).toBe(401);
  });
});

describe("none of this is needed to read a report", () => {
  it("reads the same with no account, and having one unlocks nothing", async () => {
    const h = harness();
    const id = await analyzed(h.app);
    const cookie = cookieValue(await post(h.app, "/api/auth/signup", { email: "reader@example.com", password: GOOD, claim_analysis_id: id }));
    for (const headers of [{}, asBrowser(cookie)]) {
      const body = (await (await h.app.fetch(new Request(`${BASE}/r/${id}`, { headers: { accept: "application/json", ...headers } }))).json()) as AnalyzeEnvelope;
      expect(isGated(body.analysis)).toBe(true);
    }
  });
});

describe("in the database", () => {
  it("keeps the password across a restart, and never in plain text", async () => {
    const store = new SqliteStore(":memory:");
    const app = createApp({ store, classifier: null, auth: store.auth() });
    await post(app, "/api/auth/signup", { email: "reader@example.com", password: GOOD });

    const restarted = createApp({ store, classifier: null, auth: store.auth() });
    expect((await post(restarted, "/api/auth/login", { email: "reader@example.com", password: GOOD }, {}, "6.6.6.7")).status).toBe(200);
    expect((await post(restarted, "/api/auth/login", { email: "reader@example.com", password: "wrong one" }, {}, "6.6.6.8")).status).toBe(401);

    const user = await store.auth().userByEmail("reader@example.com");
    expect(user!.password_hash).toContain("scrypt$");
    expect(user!.password_hash).not.toContain(GOOD);
    store.close();
  });
});
