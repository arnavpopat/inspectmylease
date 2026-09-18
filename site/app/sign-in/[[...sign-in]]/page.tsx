/**
 * /sign-in — the full-page sign-in.
 *
 * Mostly a fallback. Signing in normally happens in a modal, launched from
 * the top bar or from the step between the score and the paywall, because a
 * reader looking at their own report should not have to leave it to sign in.
 * This page is where Clerk sends someone when it needs a whole page of its
 * own — an expired session, an email link, an OAuth return.
 *
 * Scaffolded by `clerk init`; restyled to sit inside the site's own layout
 * rather than centring itself in the viewport under the top bar.
 */
import { SignIn } from "@clerk/nextjs";

export default function SignInPage() {
  return (
    <main className="landing auth-page">
      <SignIn />
    </main>
  );
}
