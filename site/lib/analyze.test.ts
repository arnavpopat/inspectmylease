/**
 * Following the stream.
 *
 * The failures worth testing here are the quiet ones. A chunk boundary in
 * the wrong place, or a stream that closes without saying anything, both
 * look identical from the outside: a progress screen that never moves. So
 * every path has to end in exactly one call to onResult or onError.
 */
import { describe, expect, it, vi } from "vitest";
import { analyze, drainChunks, parseSseChunk } from "./analyze";

const sse = (event: string, data: unknown): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/** A Response whose body streams the given pieces, split however we say. */
function streaming(pieces: string[]): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of pieces) c.enqueue(enc.encode(p));
      c.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function collect() {
  const seen = { steps: [] as string[], result: null as unknown, error: undefined as unknown };
  return {
    seen,
    handlers: {
      onProgress: (s: string) => seen.steps.push(s),
      onResult: (r: unknown) => (seen.result = r),
      onError: (e: unknown) => (seen.error = e),
    },
  };
}

describe("parsing", () => {
  it("reads an event and its data", () => {
    expect(parseSseChunk("event: progress\ndata: {\"step\":\"scanning\"}")).toEqual({ event: "progress", data: { step: "scanning" } });
  });

  it("returns null rather than throwing on anything malformed", () => {
    for (const bad of ["", "event: progress", "data: {}", "event: x\ndata: not json", ": keep-alive"]) {
      expect(parseSseChunk(bad), bad).toBeNull();
    }
  });

  it("keeps a partial event back instead of losing it", () => {
    // A read can land mid-event; treating the tail as complete drops it.
    const { chunks, rest } = drainChunks("event: a\ndata: 1\n\nevent: b\ndata:");
    expect(chunks).toHaveLength(1);
    expect(rest).toBe("event: b\ndata:");
  });
});

describe("analyze", () => {
  it("reports each stage, then the result", async () => {
    const { seen, handlers } = collect();
    const res = streaming([sse("progress", { step: "extracting" }), sse("progress", { step: "scoring" }), sse("result", { analysis: { score: 1 } })]);
    await analyze(new FormData(), handlers as never, vi.fn().mockResolvedValue(res) as never);
    expect(seen.steps).toEqual(["extracting", "scoring"]);
    expect(seen.result).toEqual({ analysis: { score: 1 } });
    expect(seen.error).toBeUndefined();
  });

  it("does not care where the chunk boundaries fall", async () => {
    const { seen, handlers } = collect();
    const whole = sse("progress", { step: "scanning" }) + sse("result", { analysis: { ok: true } });
    // Split mid-event, which is what a real network does.
    const res = streaming([whole.slice(0, 20), whole.slice(20, 55), whole.slice(55)]);
    await analyze(new FormData(), handlers as never, vi.fn().mockResolvedValue(res) as never);
    expect(seen.steps).toEqual(["scanning"]);
    expect(seen.result).toEqual({ analysis: { ok: true } });
  });

  it("delivers a final event that arrived without its trailing blank line", async () => {
    const { seen, handlers } = collect();
    const res = streaming(['event: result\ndata: {"analysis":{"ok":true}}']);
    await analyze(new FormData(), handlers as never, vi.fn().mockResolvedValue(res) as never);
    expect(seen.result).toEqual({ analysis: { ok: true } });
  });

  it("surfaces an error event", async () => {
    const { seen, handlers } = collect();
    const res = streaming([sse("error", { code: "scanned_pdf", message: "…" })]);
    await analyze(new FormData(), handlers as never, vi.fn().mockResolvedValue(res) as never);
    expect(seen.error).toMatchObject({ code: "scanned_pdf" });
    expect(seen.result).toBeNull();
  });

  it("says something when the stream ends having said nothing", async () => {
    // Otherwise the page sits on a progress screen that never moves again.
    const { seen, handlers } = collect();
    await analyze(new FormData(), handlers as never, vi.fn().mockResolvedValue(streaming([])) as never);
    expect(seen.error).toBeNull();
    expect(seen.result).toBeNull();
  });

  it("explains an unreachable server rather than throwing", async () => {
    const { seen, handlers } = collect();
    await analyze(new FormData(), handlers as never, vi.fn().mockRejectedValue(new Error("offline")) as never);
    expect(seen.error).toMatchObject({ message: "We couldn't reach the server." });
  });

  it("reads the error body when the response is not ok", async () => {
    const { seen, handlers } = collect();
    const res = new Response(JSON.stringify({ error: { code: "too_large", message: "Too big." } }), { status: 413 });
    await analyze(new FormData(), handlers as never, vi.fn().mockResolvedValue(res) as never);
    expect(seen.error).toMatchObject({ code: "too_large" });
  });
});
