/**
 * /auth/callback — the emailed sign-in link lands here.
 *
 * Not under /api, so it needs its own handler; the app still does the work,
 * including setting the session cookie and redirecting.
 */
import { handle } from "@/lib/app";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle;
