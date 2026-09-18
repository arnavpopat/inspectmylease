/** Served by the app, so there is one definition of it. */
import { handle } from "@/lib/app";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle;
export const HEAD = handle;
