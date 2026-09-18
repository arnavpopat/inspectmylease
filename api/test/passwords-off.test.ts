/**
 * The site with no passwords of its own.
 *
 * Supabase Auth takes passwords over at the migration (decided 2026-09-17).
 * `passwords: null` is what this app looks like the moment it does, and
 * these tests pin the two halves of that: every password route refuses
 * plainly, and signing in by emailed link still works, so the product is
 * smaller rather than broken.
 *
 * They run today, against the code as it ships, so the handover is a wiring
 * change rather than a rewrite.
 */
import { describe, expect, it } from "vitest";
import { createApp, type ApiError } from "../src/app";
import { SqliteStore } from "../src/sqlite-store";

const BASE = "http://test.local";

function app(passwords: null | undefined) {
  const store = new SqliteStore(":memory:");
  return createApp({
    store,
    classifier: null,
    auth: store.auth(),
    ...(passwords === null ? { passwords: null } : {}),
  });
}

const post = (a: ReturnType<typeof createApp>, path: string, body: unknown) =>
  a.fetch(new Request(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), { ip: "203.0.113.20" });

const CREDS = { email: "a@example.com", password: "a-long-enough-passphrase" };

describe("with passwords handed to Supabase (passwords: null)", () => {
  it.each([
    ["/api/auth/signup", CREDS],
    ["/api/auth/login", CREDS],
    ["/api/auth/password", { password: "a-long-enough-passphrase" }],
  ])("refuses %s plainly, and points at the link instead", async (path, body) => {
    const res = await post(app(null), path, body);
    expect(res.status).toBe(503);
    const err = (await res.json()) as ApiError;
    // /api/auth/password is signed-in-only, so it may refuse for that reason
    // first; what matters is that it never reaches a password check.
    expect(["passwords_unavailable", "not_signed_in"]).toContain(err.error.code);
    if (err.error.code === "passwords_unavailable") expect(err.error.hint).toContain("emailed sign-in link");
  });

  it("still sends an emailed sign-in link, because that is now the only way in", async () => {
    const res = await post(app(null), "/api/auth/request", { email: "a@example.com" });
    expect(res.status).toBe(200);
  });

  it("never creates an account from a password signup", async () => {
    const store = new SqliteStore(":memory:");
    const a = createApp({ store, classifier: null, auth: store.auth(), passwords: null });
    await post(a, "/api/auth/signup", CREDS);
    expect(await store.auth().userByEmail("a@example.com")).toBeNull();
  });
});

describe("with passwords kept here (the default, today)", () => {
  it("still signs someone up and logs them back in", async () => {
    const a = app(undefined);
    expect((await post(a, "/api/auth/signup", CREDS)).status).toBe(200);
    expect((await post(a, "/api/auth/login", CREDS)).status).toBe(200);
    expect((await post(a, "/api/auth/login", { ...CREDS, password: "wrong-but-long-enough" })).status).toBe(401);
  });
});
