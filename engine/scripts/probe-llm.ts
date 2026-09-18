/**
 * probe-llm.ts — one tiny real call to confirm the key, workspace header,
 * model, and latency before running a corpus. Prints no secrets.
 *
 *   npx tsx scripts/probe-llm.ts
 */
import { createAnthropicClassifier, DEFAULT_MODEL } from "../src/classify/anthropic";

const key = process.env["ANTHROPIC_API_KEY"] ?? "";
const ws = process.env["ANTHROPIC_WORKSPACE_ID"] ?? "";
console.log(`key: ${key ? `set (…${key.slice(-4)})` : "MISSING"}   workspace id: ${ws ? `set (${ws.slice(0, 11)}…)` : "not set"}   model: ${DEFAULT_MODEL}`);

const classifier = createAnthropicClassifier({ timeoutMs: 60_000, maxRetries: 0 });
const started = Date.now();
try {
  const text = await classifier.complete("Reply with a JSON array containing exactly one object: {\"ok\": true}. Output only the JSON.", "[]");
  console.log(`OK in ${Date.now() - started}ms: ${text.slice(0, 120)}`);
} catch (e) {
  const err = e as { status?: number; name?: string; message?: string };
  console.log(`FAILED after ${Date.now() - started}ms: ${err.name ?? "Error"} ${err.status ?? ""} ${String(err.message).slice(0, 300)}`);
  process.exit(1);
}
