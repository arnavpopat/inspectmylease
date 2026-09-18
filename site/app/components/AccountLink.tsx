"use client";

/**
 * The top-right control.
 *
 * Signed in, it is Clerk's own user button — avatar, account management and
 * sign-out, none of which is worth rebuilding — with a plain link to the
 * reports beside it, because that list is the whole point of an account here.
 *
 * Signed out, it offers a way in.
 *
 * `<Show when="...">` rather than `<SignedIn>` / `<SignedOut>`: those are
 * still exported by the package's types but throw at runtime on Core 3, so
 * the type export is not evidence they work. Found by building with real
 * keys — without them this component renders nothing and the error cannot
 * happen.
 *
 * Without Clerk configured it renders nothing rather than a dead control. A
 * "Sign in" that goes nowhere is worse than no sign-in at all.
 */
import { Show, SignInButton, UserButton } from "@clerk/nextjs";
import { clerkEnabled } from "@/lib/clerk";

export function AccountLink() {
  if (!clerkEnabled()) return <span className="account-link" aria-hidden="true" />;

  return (
    <span className="account-actions">
      <Show when="signed-in">
        <a className="account-link" href="/account">
          Your reports
        </a>
        <UserButton />
      </Show>
      <Show when="signed-out">
        <SignInButton mode="modal">
          <button type="button" className="account-link linky">
            Sign in
          </button>
        </SignInButton>
      </Show>
    </span>
  );
}
