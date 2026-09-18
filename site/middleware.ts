/**
 * Clerk's middleware, which is what makes `auth()` work in route handlers
 * and server components.
 *
 * Nothing is protected here on purpose. Reading a lease, seeing the score and
 * looking at a report are all open — the paywall is a product decision the
 * app makes per report, not a route rule. Putting it here would mean two
 * places could disagree about who may read what, and the one that is not
 * `gate.ts` would eventually be wrong.
 *
 * Without a publishable key `clerkMiddleware()` throws, and middleware runs
 * on every route — so an unconfigured deployment would 500 on its own home
 * page rather than merely lacking sign-in. It is therefore skipped entirely
 * when there is no key, and the site runs signed out.
 *
 * NOTE: `NEXT_PUBLIC_*` is inlined at build time, not read at boot. A build
 * made without the key will not pick one up later from the environment — the
 * key has to be present when `next build` runs.
 */
import { NextResponse } from "next/server";
import { clerkMiddleware } from "@clerk/nextjs/server";
import { clerkEnabled } from "@/lib/clerk";

export default clerkEnabled() ? clerkMiddleware() : () => NextResponse.next();

export const config = {
  matcher: [
    // Everything except Next's own assets and obvious static files.
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico)).*)",
    "/(api|trpc)(.*)",
    // Clerk's auto-proxy path. It must be matched or the handshake that
    // establishes a session has nowhere to land.
    "/__clerk/:path*",
  ],
};
