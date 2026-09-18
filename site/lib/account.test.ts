/**
 * Accounts, which are deliberately small.
 *
 * Two things these tests hold to. The server's own wording wins over ours,
 * because it knows why it refused. And every call survives this deployment
 * no longer doing passwords — that is not hypothetical, it is the shape the
 * app takes once Supabase Auth owns them.
 */
import { describe, expect, it, vi } from "vitest";
import { accountSubLine, isPasswordsOff, loadAccount, logIn, requestLink, signUp, whenLabel } from "./account";

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("asking for a sign-in link", () => {
  it("brings the report with it when there is one to claim", async () => {
    const f = vi.fn().mockResolvedValue(json({ sent: true }));
    await expect(requestLink("a@example.com", "an-id", f as never)).resolves.toEqual({ ok: true });
    expect(JSON.parse((f.mock.calls[0]![1] as RequestInit).body as string)).toEqual({ email: "a@example.com", claim_analysis_id: "an-id" });
  });

  it("omits the claim when there is nothing to bring", async () => {
    const f = vi.fn().mockResolvedValue(json({ sent: true }));
    await requestLink("a@example.com", null, f as never);
    expect(JSON.parse((f.mock.calls[0]![1] as RequestInit).body as string)).toEqual({ email: "a@example.com" });
  });

  it("does not lose the reader's report when the server is unreachable", async () => {
    const f = vi.fn().mockRejectedValue(new Error("offline"));
    const out = await requestLink("a@example.com", null, f as never);
    expect(out.note).toContain("still at the link on this page");
  });
});

describe("passwords", () => {
  it("passes the server's own explanation through", async () => {
    const f = vi.fn().mockResolvedValue(json({ error: { code: "already_registered", message: "That address already has an account.", hint: "Log in instead." } }, 409));
    await expect(signUp("a@example.com", "a-long-passphrase", null, f as never)).resolves.toEqual({ ok: false, note: "Log in instead." });
  });

  it("survives a deployment that has handed passwords to Supabase", async () => {
    const off = json({ error: { code: "passwords_unavailable", message: "This site doesn't use passwords.", hint: "Ask for an emailed sign-in link instead." } }, 503);
    const f = vi.fn().mockResolvedValue(off);
    const out = await logIn("a@example.com", "x", null, f as never);
    expect(out.ok).toBe(false);
    expect(out.note).toContain("emailed sign-in link");
    expect(isPasswordsOff("passwords_unavailable")).toBe(true);
    expect(isPasswordsOff("bad_credentials")).toBe(false);
  });
});

describe("the account view", () => {
  it("is signed out for anyone the server does not know", async () => {
    await expect(loadAccount(vi.fn().mockResolvedValue(json({ signed_in: false })) as never)).resolves.toEqual({ signed_in: false });
    await expect(loadAccount(vi.fn().mockResolvedValue(json({}, 401)) as never)).resolves.toEqual({ signed_in: false });
    await expect(loadAccount(vi.fn().mockRejectedValue(new Error("offline")) as never)).resolves.toEqual({ signed_in: false });
  });

  it("writes the summary line, dropping the parts that do not apply", () => {
    expect(accountSubLine({ signed_in: true, email: "a@example.com", analyses: [], reports_left: 0 })).toBe("Signed in as a@example.com.");
    expect(accountSubLine({ signed_in: true, email: "a@example.com", analyses: [{}] as never, reports_left: 1 })).toBe(
      "One lease, checked. You have one report left to use. Signed in as a@example.com.",
    );
    expect(accountSubLine({ signed_in: true, email: "a@example.com", analyses: [{}, {}] as never, reports_left: 3 })).toBe(
      "2 leases, checked. You have 3 reports left to use. Signed in as a@example.com.",
    );
  });

  it("says a subscription covers everything, rather than counting credits", () => {
    expect(accountSubLine({ signed_in: true, email: "a@example.com", analyses: [{}] as never, reports_left: 0, subscribed: true })).toContain(
      "Every lease you check is included this month.",
    );
  });

  it("never shows an unreadable date", () => {
    expect(whenLabel("not-a-date")).toBe("A lease you checked");
    expect(whenLabel("2026-09-18T10:00:00.000Z")).toMatch(/2026/);
  });
});
