/**
 * Make pdfjs's worker survive into the serverless function.
 *
 * pdfjs loads its worker through a dynamic import, which Next's file tracing
 * does not follow, so the worker never reaches production and every PDF
 * fails with `pdf_parse_failed` while a laptop is perfectly happy.
 *
 * Two copies, because the mechanisms that ship them are different and only
 * one needs to work:
 *
 *   lib/pdf-worker.json  read through `new URL(..., import.meta.url)`, the
 *                        pattern Next's tracer does follow
 *   public/pdf-worker.mjs  public/ is shipped whole, without tracing
 *
 * `outputFileTracingIncludes` is the documented answer and would not carry
 * it — measured against the emitted .nft.json, not guessed: not from
 * node_modules, not from inside the app, and not even beside a file that
 * does get included.
 */
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

try {
  const src = require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs");
  for (const [dir, name] of [["lib", "pdf-worker.json"], ["public", "pdf-worker.mjs"]]) {
    const dest = join(here, "..", dir);
    mkdirSync(dest, { recursive: true });
    copyFileSync(src, join(dest, name));
  }
  console.log(`vendored pdf worker into lib/ and public/ (from ${src})`);
} catch (e) {
  console.error("FAILED to vendor the pdf worker — PDF uploads will not work:", e);
  process.exit(1);
}
