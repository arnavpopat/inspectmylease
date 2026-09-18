/**
 * server.ts — Node host for the Web-standard app in ./app.ts.
 *
 * Environment:
 *   PORT               default 3001
 *   DATABASE_URL       a Postgres connection string; when set it is used
 *                      instead of SQLite, which is what the Supabase move needs
 *   DATABASE_PATH      default ./data/analyses.sqlite, ignored when DATABASE_URL is set
 *   ANTHROPIC_API_KEY     enables the real classifier
 *   LLM_MODE              "mock" forces the offline mock classifier; "off" forces pattern-only
 *   STRIPE_SECRET_KEY     enables checkout; without it the price still shows but nothing can be bought
 *   STRIPE_WEBHOOK_SECRET signing secret for /api/stripe/webhook; required alongside the key
 *   TRUSTED_PROXY_HOPS    how many proxies of ours sit in front; default 0, which ignores X-Forwarded-For
 *
 * Sign-in links are printed to this log until a mailer is configured. There
 * is no email provider wired up yet, so nothing is actually sent.
 */

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { INTERNAL_REQUEST_ORIGIN, baseUrl } from "../../lib/origin";
import { sitemapXml } from "../../lib/routes";
import { buildApp } from "./build-app";

export async function main(): Promise<void> {
  const port = Number(process.env["PORT"] ?? 3001);
  // Fail loudly at startup rather than serving a sitemap that names a
  // result page. `sitemapXml` throws if the route list contains one.
  sitemapXml();

  const html = readFileSync(fileURLToPath(new URL("../../web/index.html", import.meta.url)), "utf8");
  // Built by engine/scripts/build-sample-report.ts. Missing it costs the
  // /sample page and nothing else, so it must not stop the server.
  let sampleReport: string | undefined;
  try {
    sampleReport = readFileSync(fileURLToPath(new URL("../../web/sample-report.json", import.meta.url)), "utf8");
  } catch {
    console.error("no web/sample-report.json; /sample is disabled. Build it with: cd engine && npx tsx scripts/build-sample-report.ts");
  }

  const { app, describe } = await buildApp({ html, ...(sampleReport !== undefined ? { sampleReport } : {}) });

  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = Buffer.concat(chunks);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string") headers.set(k, v);
        else if (Array.isArray(v)) headers.set(k, v.join(", "));
      }
      const method = req.method ?? "GET";
      // A synthetic base, only so Node's message can become a Request the
      // router can read. Nothing published to a user comes from it; every
      // absolute link is built from baseUrl().
      const request = new Request(new URL(req.url ?? "/", INTERNAL_REQUEST_ORIGIN), {
        method,
        headers,
        ...(method === "GET" || method === "HEAD" ? {} : { body }),
      });
      const ip = req.socket.remoteAddress;
      const response = await app.fetch(request, ip !== undefined ? { ip } : {});
      const out: Record<string, string> = {};
      response.headers.forEach((v, k) => (out[k] = v));
      res.writeHead(response.status, out);
      if (response.body !== null && method !== "HEAD") {
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(value);
        }
      }
      res.end();
    } catch (e) {
      console.error("request failed", e);
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: "internal_error", message: "Something went wrong." } }));
    }
  });

  server.on("error", (e: NodeJS.ErrnoException) => {
    if (e.code === "EADDRINUSE") {
      console.error(`Port ${port} is already in use — another copy of this server is probably running.`);
      console.error(`Stop it with:  lsof -ti:${port} | xargs kill`);
      console.error(`Or start this one on a different port:  PORT=${port + 1} npm run dev`);
      process.exit(1);
    }
    throw e;
  });

  server.listen(port, () => {
    console.log(`api listening on ${baseUrl()}  (port ${port})  ${describe}`);
  });
}

if (process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((e: unknown) => {
    console.error("failed to start", e);
    process.exit(1);
  });
}
