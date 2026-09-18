/**
 * /account — the only signed-in surface.
 *
 * A list of past reports and nothing else. Each row is a date, how it
 * scored, and a link to the report, which is gated for its owner exactly as
 * it is for anyone else: an account is a way back to a report, never a way
 * past paying for one.
 *
 * Rendered on the server, so the list arrives with the page. Clerk has
 * already established who is asking by the time this runs.
 */
import { SignInButton } from "@clerk/nextjs";
import { app } from "@/lib/app";
import { viewer } from "@/lib/viewer";
import { clerkEnabled } from "@/lib/clerk";
import { bandShort } from "@/lib/bands";
import { accountSubLine, whenLabel, type AccountView } from "@/lib/account";

export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const who = await viewer();

  if (who === null) {
    return (
      <main className="landing">
        <section className="error-box">
          <h2>You&apos;re not signed in.</h2>
          <p>Sign in to see the leases you&apos;ve checked. Every report also stays at its own link, whether you&apos;re signed in or not.</p>
          <p className="center">
            {clerkEnabled() ? (
              <SignInButton mode="modal">
                <button type="button">Sign in</button>
              </SignInButton>
            ) : (
              <a className="button" href="/">
                Check a lease
              </a>
            )}
          </p>
        </section>
      </main>
    );
  }

  // Straight to the app rather than over HTTP to ourselves: same code, same
  // gate, one less hop.
  const { app: a } = await app();
  const res = await a.fetch(new Request("http://internal/api/account", { headers: { accept: "application/json" } }), { user: who });
  const view = (await res.json()) as AccountView;
  const analyses = view.analyses ?? [];

  return (
    <main className="landing">
      <section id="account" aria-labelledby="account-title">
        <h2 id="account-title">Your reports</h2>
        <p className="account-sub">{accountSubLine(view)}</p>

        <ul className="report-list">
          {analyses.map((r) => (
            <li key={r.analysis_id}>
              <a href={`/r/${r.analysis_id}`}>
                <span className="report-when">{whenLabel(r.created_at)}</span>
                <span className={`report-band band-${r.band}`}>{bandShort(r.band)}</span>
              </a>
            </li>
          ))}
        </ul>

        {analyses.length === 0 && (
          <p className="account-empty">
            Nothing here yet. Every lease you check from now on will show up on this page. <a href="/">Check a lease</a>
          </p>
        )}

        <div className="actions">
          <a className="button" href="/">
            Check another lease
          </a>
        </div>
      </section>
    </main>
  );
}
