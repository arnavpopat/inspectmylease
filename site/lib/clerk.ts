/**
 * lib/clerk.ts — whether this deployment has Clerk configured.
 *
 * Clerk's provider throws without a publishable key, which would take the
 * whole site down rather than just sign-in. That is the wrong trade here:
 * reading a lease and seeing a score never needed an account, so a machine
 * with no keys should still do all of that, signed out.
 *
 * It also means the app runs for anyone who clones it without credentials,
 * which is how it was developed before the keys existed.
 */
export const CLERK_PUBLISHABLE_KEY = process.env["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY"] ?? "";

export const clerkEnabled = (): boolean => CLERK_PUBLISHABLE_KEY !== "";
