/**
 * lib/pdf.ts — putting pdfjs's worker somewhere pdfjs can import it.
 *
 * pdfjs finds its worker relative to its own module, and under Next that
 * file is not there: the import is dynamic, tracing does not follow it, and
 * the worker never reaches the serverless function. Production fails every
 * PDF with `pdf_parse_failed` while a laptop is perfectly happy.
 *
 * `new URL("./x", import.meta.url)` is the form Next's tracer understands,
 * which is why the payload sits beside this file rather than anywhere more
 * sensible, and why it is named `.json` — see scripts/vendor-pdf-worker.mjs.
 * It is copied out to the one writable directory a function has, because
 * pdfjs needs to import it as a module and it does not ship as one.
 *
 * Done once per process, never on the request path.
 */
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setPdfWorkerSrc } from "@inspectmylease/engine";

let done = false;

/** Every place the payload might have landed, best first. */
function sources(): string[] {
  const out: string[] = [];
  // The traced copy: a static URL relative to this module.
  try {
    out.push(fileURLToPath(new URL("./pdf-worker.json", import.meta.url)));
  } catch {
    // Bundled somewhere import.meta.url does not resolve; the paths below
    // still stand a chance.
  }
  for (const rel of ["public/pdf-worker.mjs", "site/public/pdf-worker.mjs", "../public/pdf-worker.mjs", "lib/pdf-worker.json"]) {
    out.push(join(process.cwd(), rel));
  }
  return out;
}

export function configurePdfWorker(): void {
  if (done) return;
  done = true;

  const source = sources().find((p) => existsSync(p));
  if (source === undefined) {
    // Said out loud, because it predicts every PDF upload failing while the
    // message a reader sees blames their file rather than us.
    console.error(`pdf worker payload not found from ${process.cwd()}; PDF uploads will fail. Looked in: ${sources().join(", ")}`);
    return;
  }

  try {
    const dir = join(tmpdir(), "inspectmylease");
    mkdirSync(dir, { recursive: true });
    const worker = join(dir, "pdf.worker.mjs");
    if (!existsSync(worker)) copyFileSync(source, worker);
    setPdfWorkerSrc(worker);
    console.error(`pdf worker staged from ${source}`);
  } catch (e) {
    console.error("could not stage the pdf worker; PDF uploads will fail:", e);
  }
}
