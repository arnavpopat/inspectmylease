/**
 * Every route that returns an AnalysisResult must pass it through
 * `gateResult`. Proven by injecting a gate that stamps the result and
 * asserting the stamp is present on every response shape.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createMockClassifier, gateResult, isGated, type AnalysisResult, type ViewerTier } from "@inspectmylease/engine";
import { createApp, type AnalyzeEnvelope } from "../src/app";
import { MemoryStore } from "../src/store";

const HOSTILE = readFileSync(new URL("../../engine/test/fixtures/hostile-lease.txt", import.meta.url), "utf8");
const BASE = "http://test.local";
const STAMP = "GATED-BY-TEST";

function stampingGate(): { gate: typeof gateResult; calls: ViewerTier[] } {
  const calls: ViewerTier[] = [];
  const gate = (r: AnalysisResult, tier: ViewerTier): AnalysisResult => {
    calls.push(tier);
    return { ...r, summary: { ...r.summary, verdict_line: STAMP } };
  };
  return { gate, calls };
}

async function sseResult(res: Response): Promise<AnalyzeEnvelope> {
  const chunk = (await res.text()).split("\n\n").find((c) => c.startsWith("event: result"))!;
  return JSON.parse(/^data: (.+)$/m.exec(chunk)![1]!) as AnalyzeEnvelope;
}

describe("every AnalysisResult passes through gateResult", () => {
  it("POST json, POST stream, GET /r, and GET alias all return the gated result", async () => {
    const { gate, calls } = stampingGate();
    const store = new MemoryStore();
    const app = createApp({ store, classifier: createMockClassifier(), gate });
    const post = (headers: Record<string, string> = {}, path = "/api/analyze") =>
      app.fetch(new Request(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ text: HOSTILE, context: { lease_type: "direct" } }) }), { ip: "1.1.1.1" });

    const viaJson = (await (await post()).json()) as AnalyzeEnvelope;
    expect(viaJson.analysis.summary.verdict_line).toBe(STAMP);

    const viaStream = await sseResult(await post({ accept: "text/event-stream" }));
    expect(viaStream.analysis.summary.verdict_line).toBe(STAMP);

    const id = viaJson.analysis.analysis_id;
    const viaR = (await (await app.fetch(new Request(`${BASE}/r/${id}`))).json()) as AnalyzeEnvelope;
    expect(viaR.analysis.summary.verdict_line).toBe(STAMP);

    const viaAlias = (await (await app.fetch(new Request(`${BASE}/api/analyze/${id}`))).json()) as AnalyzeEnvelope;
    expect(viaAlias.analysis.summary.verdict_line).toBe(STAMP);

    // One gate call per AnalysisResult returned, all as "anon" (no auth exists).
    expect(calls).toEqual(["anon", "anon", "anon", "anon"]);

    // The gate shapes the response, not the stored row.
    const row = await store.get(id);
    expect(row!.result.summary.verdict_line).not.toBe(STAMP);
  });

  it("tierFor is consulted per request and passed to the gate", async () => {
    const { gate, calls } = stampingGate();
    const app = createApp({ store: new MemoryStore(), classifier: null, gate, tierFor: (req) => (req.headers.get("x-test-tier") === "paid" ? "paid" : "anon") });
    const body = JSON.stringify({ text: HOSTILE, context: { lease_type: "direct" } });
    const created = (await (await app.fetch(new Request(`${BASE}/api/analyze`, { method: "POST", headers: { "content-type": "application/json", "x-test-tier": "paid" }, body }), { ip: "1.1.1.2" })).json()) as AnalyzeEnvelope;
    await app.fetch(new Request(`${BASE}/r/${created.analysis.analysis_id}`, { headers: { "x-test-tier": "paid" } }));
    await app.fetch(new Request(`${BASE}/r/${created.analysis.analysis_id}`));
    expect(calls).toEqual(["paid", "paid", "anon"]);
  });

  it("the default gate is the engine's gateResult, and anonymous is the default tier", async () => {
    const app = createApp({ store: new MemoryStore(), classifier: null });
    const res = await app.fetch(new Request(`${BASE}/api/analyze`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: HOSTILE, context: { lease_type: "direct" } }) }), { ip: "1.1.1.3" });
    const body = (await res.json()) as AnalyzeEnvelope;
    // No tierFor given, so the viewer is anonymous and the hostile lease is gated.
    expect(isGated(body.analysis)).toBe(true);
    const paid = createApp({ store: new MemoryStore(), classifier: null, tierFor: () => "paid" });
    const full = (await (await paid.fetch(new Request(`${BASE}/api/analyze`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: HOSTILE, context: { lease_type: "direct" } }) }), { ip: "1.1.1.4" })).json()) as AnalyzeEnvelope;
    expect(isGated(full.analysis)).toBe(false);
  });

  it("app.ts has exactly one place that puts an AnalysisResult into a response", () => {
    // Structural guard: `analysis:` must appear only inside the envelope() choke point.
    const src = readFileSync(new URL("../src/app.ts", import.meta.url), "utf8");
    // (the `analysis: AnalysisResult;` line in the envelope interface is a type, not a value)
    const occurrences = src.match(/^\s*analysis:\s(?!GatedResult;)/gm) ?? [];
    expect(occurrences).toHaveLength(1);
    expect(src).toMatch(/analysis: gate\(result, tier\)/);
  });
});
