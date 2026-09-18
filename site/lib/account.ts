/**
 * lib/account.ts — signing in, and the list of past reports.
 *
 * An account here is small on purpose: the list of past reports is the whole
 * of it. Nothing about reading a report needs one, because the report's own
 * link works forever either way.
 *
 * Every call tolerates `passwords_unavailable`. That is not a hypothetical:
 * it is the shape this app takes once Supabase Auth owns passwords, and the
 * emailed link has to carry sign-in on its own when it does.
 */
import type { AnalysisSummary } from "@inspectmylease/api/store";

export interface AccountView {
  signed_in: boolean;
  email?: string;
  analyses?: AnalysisSummary[];
  reports_left?: number;
  subscribed?: boolean;
}

export interface Outcome {
  ok: boolean;
  /** What to show the reader. Always set when `ok` is false. */
  note?: string;
}

/** The server's own wording first; ours only when it offers none. */
function noteFrom(body: { error?: { message?: string; hint?: string } }, fallback: string): string {
  return body.error?.hint ?? body.error?.message ?? fallback;
}

const UNREACHABLE = "We couldn't reach the server. Your report is still at the link on this page.";

/** True when this deployment no longer does passwords of its own. */
export const isPasswordsOff = (code: string | undefined): boolean => code === "passwords_unavailable" || code === "auth_unavailable";

async function post(path: string, body: unknown, fetchImpl: typeof fetch): Promise<{ ok: boolean; body: Record<string, unknown> }> {
  const res = await fetchImpl(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const parsed = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, body: parsed };
}

/**
 * Ask for a sign-in link, optionally bringing a report with it.
 *
 * The same request sits behind both forms: the one in the corner, and the
 * one at the bottom of a report.
 */
export async function requestLink(email: string, claimAnalysisId: string | null, fetchImpl: typeof fetch = fetch): Promise<Outcome> {
  try {
    const { ok, body } = await post("/api/auth/request", { email, ...(claimAnalysisId ? { claim_analysis_id: claimAnalysisId } : {}) }, fetchImpl);
    return ok ? { ok: true } : { ok: false, note: noteFrom(body as never, "We couldn't send that. Please try again.") };
  } catch {
    return { ok: false, note: UNREACHABLE };
  }
}

export async function signUp(email: string, password: string, claimAnalysisId: string | null, fetchImpl: typeof fetch = fetch): Promise<Outcome> {
  try {
    const { ok, body } = await post("/api/auth/signup", { email, password, ...(claimAnalysisId ? { claim_analysis_id: claimAnalysisId } : {}) }, fetchImpl);
    return ok ? { ok: true } : { ok: false, note: noteFrom(body as never, "We couldn't create that account.") };
  } catch {
    return { ok: false, note: UNREACHABLE };
  }
}

export async function logIn(email: string, password: string, claimAnalysisId: string | null, fetchImpl: typeof fetch = fetch): Promise<Outcome> {
  try {
    const { ok, body } = await post("/api/auth/login", { email, password, ...(claimAnalysisId ? { claim_analysis_id: claimAnalysisId } : {}) }, fetchImpl);
    return ok ? { ok: true } : { ok: false, note: noteFrom(body as never, "That email and password don't match.") };
  } catch {
    return { ok: false, note: UNREACHABLE };
  }
}

export async function signOut(fetchImpl: typeof fetch = fetch): Promise<void> {
  try {
    await fetchImpl("/api/auth/signout", { method: "POST" });
  } catch {
    // Nothing useful to say: the cookie either went or it did not, and the
    // next page load will tell the truth about which.
  }
}

/** The signed-in view, or `{ signed_in: false }` for anyone else. */
export async function loadAccount(fetchImpl: typeof fetch = fetch): Promise<AccountView> {
  try {
    const res = await fetchImpl("/api/account", { headers: { accept: "application/json" }, cache: "no-store" });
    const body = (await res.json()) as AccountView;
    return res.ok && body.signed_in ? body : { signed_in: false };
  } catch {
    return { signed_in: false };
  }
}

/** A date as the reader's own locale writes it. */
export function whenLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "A lease you checked";
  return d.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}

/**
 * The line under "Your reports": how many, what is left to spend, and who
 * is signed in. Empty parts are dropped rather than left as gaps.
 */
export function accountSubLine(view: AccountView): string {
  const n = view.analyses?.length ?? 0;
  const counted = n === 0 ? "" : n === 1 ? "One lease, checked." : `${n} leases, checked.`;

  const left = view.reports_left ?? 0;
  const standing = view.subscribed
    ? "Every lease you check is included this month."
    : left === 1
      ? "You have one report left to use."
      : left > 1
        ? `You have ${left} reports left to use.`
        : "";

  return [counted, standing, view.email ? `Signed in as ${view.email}.` : ""].filter(Boolean).join(" ");
}
