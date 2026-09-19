/**
 * lib/app.ts — the one app instance this deployment uses.
 *
 * Built once per server process and reused, because building it opens a
 * database pool and reads the classifier configuration. A serverless
 * instance handles many requests; paying that cost per request would be a
 * connection storm against Postgres.
 *
 * The promise, not the app, is what gets cached: two requests arriving
 * during a cold start must wait on the same build rather than start two.
 */
import { buildApp, type BuiltApp } from "@inspectmylease/api/build-app";
import { configurePdfWorker } from "./pdf";
import { sampleReport } from "./statics";
import { viewer } from "./viewer";

let building: Promise<BuiltApp> | null = null;

export function app(): Promise<BuiltApp> {
  // Before anything can read a PDF, and once per process.
  configurePdfWorker();
  const sample = sampleReport();
  building ??= buildApp({ ...(sample !== undefined ? { sampleReport: sample } : {}) });
  return building;
}

/**
 * Hand a Next request to the app, with whoever Clerk says is making it.
 *
 * `info.ip` is deliberately absent: a route handler on Vercel is given
 * headers, not a socket. The rate limiter therefore has nothing to fall back
 * to, which is why `TRUSTED_PROXY_HOPS` must be set to 1 in production —
 * without it every caller shares one bucket. See api/src/ratelimit.ts.
 *
 * `info.user` is the verified Clerk session. The app trusts it completely,
 * so it is set here and nowhere else.
 */
export async function handle(request: Request): Promise<Response> {
  const [{ app: a }, who] = await Promise.all([app(), viewer()]);
  return a.fetch(request, who === null ? {} : { user: who });
}
