/**
 * Signing in somewhere else.
 *
 * Clerk owns identity in the deployed app, and `createApp` cannot ask it
 * anything — `auth()` needs Next's request context, and this module knows
 * nothing about a framework. So the route handler verifies the session and
 * passes the answer in as `info.user`.
 *
 * That value is trusted absolutely, which is exactly why it is worth testing:
 * it must be honoured when our own server sets it, and it must be impossible
 * for a caller to set it from outside.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createMockClassifier } from "@inspectmylease/engine";
import { createApp, type AnalyzeEnvelope } from "../src/app";
import { SqliteStore } from "../src/sqlite-store";

const CLEAN = readFileSync(new URL("../../engine/test/fixtures/clean-lease.txt", import.meta.url), "utf8");
const CONTEXT = { state: "CA", lease_type: "direct", monthly_rent_cents: 240000, already_signed: false };
const BASE = "http://test.local";
const CLERK = { user_id: "user_2abcDEF", email: "a@example.com" };

function app() {
  const store = new SqliteStore(":memory:");
  return { store, app: createApp({ store, classifier: createMockClassifier(), auth: store.auth(), entitlements: store.entitlements(), passwords: null }) };
}

const account = (a: ReturnType<typeof createApp>, info: Record<string, unknown>) =>
  a.fetch(new Request(`${BASE}/api/account`, { headers: { accept: "application/json" } }), info);

describe("a user the host has already verified", () => {
  it("is signed in, with no session cookie anywhere", async () => {
    const { app: a } = app();
    const body = (await (await account(a, { user: CLERK })).json()) as { signed_in: boolean; email: string };
    expect(body).toMatchObject({ signed_in: true, email: "a@example.com" });
  });

  it("gets a local row on first sight, and the same one after that", async () => {
    // Entitlements, credits and saved analyses are all keyed to a user_id
    // that has to exist here, whoever did the authenticating.
    const { app: a, store } = app();
    await account(a, { user: CLERK });
    const first = await store.auth().userByEmail("a@example.com");
    expect(first?.user_id).toBe("user_2abcDEF");
    expect(first?.password_hash ?? null).toBeNull();

    await account(a, { user: CLERK });
    const again = await store.auth().userByEmail("a@example.com");
    expect(again).toEqual(first);
  });

  it("keeps their analyses, so the account list is theirs", async () => {
    const { app: a } = app();
    const created = (await (
      await a.fetch(new Request(`${BASE}/api/analyze`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: CLEAN, context: CONTEXT }) }), {
        ip: "203.0.113.9",
        user: CLERK,
      })
    ).json()) as AnalyzeEnvelope;

    const body = (await (await account(a, { user: CLERK })).json()) as { analyses: { analysis_id: string }[] };
    expect(body.analyses.map((x) => x.analysis_id)).toContain(created.analysis.analysis_id);
  });

  it("is nobody when the host says nothing", async () => {
    const { app: a } = app();
    const body = (await (await account(a, {})).json()) as { signed_in: boolean };
    expect(body.signed_in).toBe(false);
  });

  it("cannot be claimed by a header, a cookie or a body", async () => {
    // The only way in is our own server code setting info.user after
    // verifying a session. Everything a caller can write is ignored.
    const { app: a } = app();
    const forged = new Request(`${BASE}/api/account`, {
      headers: {
        accept: "application/json",
        "x-user-id": CLERK.user_id,
        "x-user-email": CLERK.email,
        cookie: `user=${CLERK.user_id}; session=anything`,
        authorization: "Bearer whatever",
      },
    });
    const body = (await (await a.fetch(forged, { ip: "203.0.113.9" })).json()) as { signed_in: boolean };
    expect(body.signed_in).toBe(false);
  });
});
