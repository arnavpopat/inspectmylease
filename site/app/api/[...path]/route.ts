/**
 * Every /api/* route, handed straight to the app.
 *
 * `createApp` already owns routing, parsing, gating and error shapes, and it
 * speaks Web `Request`/`Response` — which is what a Next route handler
 * speaks. So this file is delegation and nothing else, and the API cannot
 * drift between the Node server and the deployed site.
 */
import { handle } from "@/lib/app";

// Postgres, pdfjs and scrypt are Node libraries. This is not an edge app.
export const runtime = "nodejs";
// Every route here reads a database or a cookie; none of it is static.
export const dynamic = "force-dynamic";

export const GET = handle;
export const POST = handle;
export const HEAD = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
