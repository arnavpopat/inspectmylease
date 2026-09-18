/**
 * classify/anthropic.ts — the Claude-backed `Classifier`.
 *
 * SCHEMA.md §0.3: temperature 0, and the model sees only the candidate span
 * plus surrounding context, never the whole document (the orchestrator
 * guarantees the second part; this file guarantees the first).
 *
 * Model choice: the spec requires `temperature: 0`. Claude Sonnet 5 rejects
 * sampling parameters (400), so the default is Claude Sonnet 4.6, the
 * current Sonnet that still accepts them. Passing a model that does not
 * accept `temperature` (Sonnet 5 or newer) omits the field.
 */

import Anthropic from "@anthropic-ai/sdk";
import { EMPTY_USAGE } from "./usage";
import type { Classifier, TokenUsage } from "./types";

export const DEFAULT_MODEL = "claude-sonnet-4-6";

/** Models on which `temperature` is still an accepted parameter. */
const ACCEPTS_TEMPERATURE = new Set(["claude-sonnet-4-6", "claude-opus-4-6", "claude-haiku-4-5", "claude-sonnet-4-5", "claude-opus-4-5"]);

/** Eight items at a few hundred tokens each fits comfortably; classification is deliberately short. */
export const MAX_TOKENS = 8192;

/**
 * The slice of the SDK client this module uses. The real `Anthropic` client
 * satisfies it; tests and offline development pass a fake (see ./mock.ts).
 */
export interface MessagesClient {
  messages: {
    create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message>;
  };
}

export interface AnthropicClassifierOptions {
  model?: string;
  apiKey?: string;
  /**
   * Sent as the `anthropic-workspace-id` header. Required when the API key
   * is not scoped to a workspace. Defaults to ANTHROPIC_WORKSPACE_ID.
   */
  workspaceId?: string;
  /** Per-request timeout in milliseconds. Default 120s; a classification batch should take seconds. */
  timeoutMs?: number;
  /** SDK retries on 429/5xx/network. Default 2. */
  maxRetries?: number;
  /** Inject a client. Required for any test; never let a test construct a real one. */
  client?: MessagesClient;
}

/**
 * The exact request body, as a pure function so tests can assert on it
 * without a network.
 *
 * `schema` is the caller's, not this module's: the decision and prose passes
 * constrain their responses differently, and forcing one shape on every
 * caller is what previously left the dev-only gap finder asking for free
 * text under the classification schema.
 */
export function buildRequest(system: string, user: string, model: string, schema?: object): Anthropic.MessageCreateParamsNonStreaming {
  const params: Anthropic.MessageCreateParamsNonStreaming = {
    model,
    max_tokens: MAX_TOKENS,
    system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: user }],
  };
  if (schema !== undefined) params.output_config = { format: { type: "json_schema", schema: schema as Record<string, unknown> } };
  if (ACCEPTS_TEMPERATURE.has(model)) params.temperature = 0;
  return params;
}

/**
 * Adds one response's usage to a running total.
 *
 * The SDK types these as required, but they are read defensively anyway: a
 * miscount here would quietly bias the only measurement we have of what a
 * report costs, and a missing field should read as zero rather than NaN.
 */
function record(total: TokenUsage, usage: Anthropic.Usage | undefined): void {
  total.calls += 1;
  if (usage === undefined || usage === null) return;
  total.input_tokens += usage.input_tokens ?? 0;
  total.output_tokens += usage.output_tokens ?? 0;
  total.cache_creation_input_tokens += usage.cache_creation_input_tokens ?? 0;
  total.cache_read_input_tokens += usage.cache_read_input_tokens ?? 0;
}

export function createAnthropicClassifier(options: AnthropicClassifierOptions = {}): Classifier {
  const model = options.model ?? DEFAULT_MODEL;
  const workspaceId = options.workspaceId ?? process.env["ANTHROPIC_WORKSPACE_ID"];
  const client: MessagesClient =
    options.client ??
    new Anthropic({
      timeout: options.timeoutMs ?? 120_000,
      maxRetries: options.maxRetries ?? 2,
      ...(options.apiKey !== undefined ? { apiKey: options.apiKey } : {}),
      ...(workspaceId !== undefined && workspaceId !== "" ? { defaultHeaders: { "anthropic-workspace-id": workspaceId } } : {}),
    });
  const spent: TokenUsage = { ...EMPTY_USAGE };
  return {
    async complete(system, user, schema) {
      const response = await client.messages.create(buildRequest(system, user, model, schema));
      // Counted before the stop-reason checks below: a refused or truncated
      // response was still generated, and is still on the bill.
      record(spent, response.usage);
      if (response.stop_reason === "refusal") throw new Error("model refused the classification request");
      if (response.stop_reason === "max_tokens") throw new Error("classification response truncated at max_tokens");
      let text = "";
      for (const block of response.content) if (block.type === "text") text += block.text;
      return text;
    },
    usage: () => ({ ...spent }),
  };
}
