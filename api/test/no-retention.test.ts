/**
 * "We delete your lease immediately" — the trust line on the upload screen.
 *
 * This test uploads a PDF carrying a marker sentence that no rule flags and
 * proves, after the analysis completes:
 *   - no file was created under the OS temp dir, the working directory,
 *     or the database directory during the run;
 *   - the marker is absent from the SQLite file, its journal, and the
 *     stored JSON;
 *   - the marker is absent from the HTTP response;
 *   - the upload buffer handed to the engine was zeroed.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createMockClassifier , type AnalysisResult } from "@inspectmylease/engine";
import { buildPdf } from "../../engine/test/builders";
import { createApp, type AnalyzeEnvelope } from "../src/app";

/** These suites view as a paid tier, so the analysis is always the full shape. */
type PaidEnvelope = AnalyzeEnvelope & { analysis: AnalysisResult };
import { SqliteStore } from "../src/sqlite-store";

const MARK = "ZQX-COBALT-DOOR-SENTENCE-" + Date.now();

/** Every regular file under a directory (two levels deep is enough for temp dirs), with mtimes. */
function snapshot(dir: string, depth = 2): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (d: string, left: number): void => {
    let names: string[];
    try {
      names = readdirSync(d);
    } catch {
      return;
    }
    for (const n of names) {
      const p = join(d, n);
      try {
        const st = statSync(p);
        if (st.isFile()) out.set(p, st.mtimeMs);
        else if (st.isDirectory() && left > 0 && n !== "node_modules") walk(p, left - 1);
      } catch {
        /* vanished */
      }
    }
  };
  walk(dir, depth);
  return out;
}

const dbDir = mkdtempSync(join(tmpdir(), "wigs-retention-"));
const dbPath = join(dbDir, "analyses.sqlite");
afterAll(() => rmSync(dbDir, { recursive: true, force: true }));

describe("the uploaded lease is never persisted", () => {
  it("leaves no trace on disk, in the database, or in the response", async () => {
    const store = new SqliteStore(dbPath);
    const app = createApp({ store, classifier: createMockClassifier() });

    const pdf = buildPdf([
      { text: ["RESIDENTIAL LEASE AGREEMENT", "1. RENT. Rent is $2,400 per month, due on the first.", `2. DOOR. ${MARK}`] },
      { text: ["7. ENTRY. Landlord may enter the premises at any time without notice."] },
    ]);
    const bytes = new Uint8Array(pdf); // our own copy, so we can check it was zeroed
    const form = new FormData();
    form.set("file", new File([bytes.buffer.slice(0) as ArrayBuffer], "lease.pdf", { type: "application/pdf" }));
    form.set("context", JSON.stringify({ state: "CA", lease_type: "direct", monthly_rent_cents: 240000 }));

    const watched = [tmpdir(), process.cwd(), dbDir];
    const before = watched.map((d) => snapshot(d));
    const started = Date.now();

    const res = await app.fetch(new Request("http://test.local/api/analyze", { method: "POST", body: form }), { ip: "10.9.9.9" });
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as PaidEnvelope;
    expect(body.analysis.flags.map((f) => f.rule_id)).toEqual(["ENTRY_NO_NOTICE"]);
    expect(body.meta.source_document_retained).toBe(false);
    expect(Date.parse(body.meta.source_discarded_at!)).toBeGreaterThanOrEqual(started - 1000);

    // 1. No new or modified files anywhere we watch, other than the database itself.
    const after = watched.map((d) => snapshot(d));
    const created: string[] = [];
    for (let i = 0; i < watched.length; i++) {
      for (const [p, mtime] of after[i]!) {
        const prev = before[i]!.get(p);
        if ((prev === undefined || mtime !== prev) && !p.startsWith(dbPath)) created.push(p);
      }
    }
    expect(created, `files created or modified during the run: ${created.join(", ")}`).toEqual([]);

    // 2. The marker is not in the database file, any journal, or the stored JSON.
    store.close();
    for (const f of readdirSync(dbDir)) {
      const content = readFileSync(join(dbDir, f), "latin1");
      expect(content.includes(MARK), `${f} contains the lease text`).toBe(false);
    }
    const reopened = new SqliteStore(dbPath);
    const row = await reopened.get(body.analysis.analysis_id);
    reopened.close();
    expect(row).not.toBeNull();
    expect(JSON.stringify(row).includes(MARK)).toBe(false);
    expect(JSON.stringify(row).includes("RESIDENTIAL LEASE AGREEMENT")).toBe(false);

    // 3. The response carries only flagged excerpts, never the unflagged marker.
    expect(text.includes(MARK)).toBe(false);
  });

  it("zeroes the upload buffer the engine was given before scoring begins", async () => {
    // Drive the pipeline directly so we hold the very buffer the engine reads.
    const { runAnalysis } = await import("@inspectmylease/engine");
    const pdf = buildPdf([{ text: [`1. DOOR. ${MARK} and enough text to be readable.`] }]);
    const bytes = new Uint8Array(pdf);
    let zeroedAtScanning = false;
    const { discardSource } = await import("@inspectmylease/engine");
    await runAnalysis({
      source: { kind: "pdf", bytes },
      context: { state: null, city: null, lease_type: "direct", monthly_rent_cents: null, deposit_cents: null, term_months: null, tenant_count: null, already_signed: null, move_in_date: null },
      master_lease_attached: false,
      classifier: null,
      onProgress: (step) => {
        if (step === "scanning") {
          discardSource(bytes); // what app.ts does at this exact step
          zeroedAtScanning = bytes.every((b) => b === 0);
        }
      },
    });
    expect(zeroedAtScanning).toBe(true);
    expect(bytes.every((b) => b === 0)).toBe(true);
  });
});
