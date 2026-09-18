/**
 * lib/viewer.ts — turning a Clerk session into the user the API understands.
 *
 * The API is framework-agnostic: it cannot call `auth()`, which needs Next's
 * request context. So this is the one place a verified Clerk session becomes
 * the `info.user` the app trusts, and it must stay the only one — that value
 * is believed absolutely downstream.
 *
 * Clerk's user id is used as our `user_id` directly. No mapping table, no
 * sync job, nothing to drift: entitlements, credits and saved analyses are
 * keyed to the same string Clerk uses.
 */
import { currentUser } from "@clerk/nextjs/server";

export interface Viewer {
  user_id: string;
  email: string;
}

/**
 * The signed-in reader, or null.
 *
 * Returns null rather than throwing when Clerk is not configured, so the app
 * still runs — signed out — on a machine with no keys. An account is a
 * convenience here; reading a report never depended on one.
 */
export async function viewer(): Promise<Viewer | null> {
  try {
    const user = await currentUser();
    if (user === null) return null;
    const email = user.primaryEmailAddress?.emailAddress ?? user.emailAddresses[0]?.emailAddress;
    // No address means nothing to key a purchase or a receipt to, so this is
    // not somebody we can treat as signed in.
    if (email === undefined || email === "") return null;
    return { user_id: user.id, email };
  } catch {
    return null;
  }
}
