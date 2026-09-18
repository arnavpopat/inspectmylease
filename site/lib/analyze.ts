/**
 * lib/analyze.ts — sending a lease and following the stream back.
 *
 * `/api/analyze?stream=1` answers with Server-Sent Events: `progress` as
 * each stage starts, then one `result` or one `error`. Streaming is what
 * lets the page name the stage it is on rather than show an unexplained
 * minute of spinner, and the stage names come from the server so the page
 * cannot claim progress the engine has not made.
 *
 * The parsing is kept here, apart from React, because it is the part worth
 * testing: a dropped chunk boundary shows up as an analysis that silently
 * never finishes.
 */
import type { AnalyzeEnvelope, ApiError } from "@inspectmylease/api";

export type ProgressStep = "extracting" | "scanning" | "classifying" | "scoring";

/** The stages, in the order the engine runs them. */
export const STEP_ORDER: readonly ProgressStep[] = ["extracting", "scanning", "classifying", "scoring"];

export const STEP_LABEL: Record<ProgressStep, string> = {
  extracting: "Reading the document",
  scanning: "Looking for risky clauses",
  classifying: "Reading each risky clause closely",
  scoring: "Adding it all up",
};

export type SseMessage =
  | { event: "progress"; data: { step: ProgressStep } }
  | { event: "result"; data: AnalyzeEnvelope }
  | { event: "error"; data: ApiError["error"] };

/** One `event:`/`data:` pair, or null for anything that is not both. */
export function parseSseChunk(chunk: string): SseMessage | null {
  const ev = /^event: (.+)$/m.exec(chunk);
  const data = /^data: (.+)$/m.exec(chunk);
  if (!ev || !data) return null;
  try {
    return { event: ev[1], data: JSON.parse(data[1]!) } as SseMessage;
  } catch {
    return null;
  }
}

/**
 * Split a stream buffer on event boundaries.
 *
 * Returns the complete chunks and whatever is left over. The remainder
 * matters: a read can land mid-event, and treating a partial event as a
 * whole one loses it.
 */
export function drainChunks(buffer: string): { chunks: string[]; rest: string } {
  const parts = buffer.split("\n\n");
  const rest = parts.pop() ?? "";
  return { chunks: parts, rest };
}

export interface AnalyzeHandlers {
  onProgress: (step: ProgressStep) => void;
  onResult: (envelope: AnalyzeEnvelope) => void;
  onError: (error: Partial<ApiError["error"]> | null) => void;
}

const UNREACHABLE = {
  message: "We couldn't reach the server.",
  hint: "Check your internet connection and try again.",
};

/**
 * Post a lease and drive the handlers from the stream.
 *
 * Never throws. A reader who has just handed over their lease gets an
 * explanation on the page, not an exception in a console they will not open.
 */
export async function analyze(body: FormData, handlers: AnalyzeHandlers, fetchImpl: typeof fetch = fetch): Promise<void> {
  let response: Response;
  try {
    response = await fetchImpl("/api/analyze?stream=1", { method: "POST", body, headers: { accept: "text/event-stream" } });
  } catch {
    handlers.onError(UNREACHABLE);
    return;
  }

  if (!response.ok || !response.body) {
    try {
      const j = (await response.json()) as ApiError;
      handlers.onError(j?.error ?? null);
    } catch {
      handlers.onError(null);
    }
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;

  const handle = (chunk: string): void => {
    const msg = parseSseChunk(chunk);
    if (!msg) return;
    if (msg.event === "progress") handlers.onProgress(msg.data.step);
    else if (msg.event === "result") {
      finished = true;
      handlers.onResult(msg.data);
    } else if (msg.event === "error") {
      finished = true;
      handlers.onError(msg.data);
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const { chunks, rest } = drainChunks(buffer);
      buffer = rest;
      for (const c of chunks) handle(c);
    }
    // A stream can end without its last event having a trailing blank line.
    if (buffer.trim()) handle(buffer);
  } catch {
    handlers.onError(UNREACHABLE);
    return;
  }

  // The connection closed with no result and no error. Saying nothing would
  // leave the page on a progress screen that never moves again.
  if (!finished) handlers.onError(null);
}
