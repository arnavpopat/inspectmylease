/**
 * classify/mock.ts — offline stand-ins for the model. Zero network.
 *
 * Two levels:
 *   - `createMockClassifier()` implements `Classifier` directly and answers
 *     every span deterministically from the rule table. Use it for local
 *     development and for any test of pipeline behavior.
 *   - `createFakeAnthropicClient()` implements the SDK slice
 *     `createAnthropicClassifier` uses, so the real request-building and
 *     response-reading code runs against a canned `Message`. Use it to test
 *     the client itself.
 *
 * Neither ever calls the network. Development and tests run against these;
 * the real client is reached only by production code with a real key.
 */

import type Anthropic from "@anthropic-ai/sdk";
import { PROSE_TEMPLATES } from "../prose/templates";
import { RULES, type RuleId } from "../rules";
import type { MessagesClient } from "./anthropic";
import { PROSE_SYSTEM_PROMPT } from "./prompt";
import type { Classification, ClassificationRequest, Classifier, Decision, Prose, ProseRequest } from "./types";

const RULE = new Map(RULES.map((r) => [r.rule_id, r]));

/** A deterministic, well-formed answer for one request, derived from the rule table. */
export function mockAnswer(req: ClassificationRequest, over: Partial<Classification> = {}): Classification {
  const rule = RULE.get(req.rule_id as RuleId);
  const prose = PROSE_TEMPLATES[req.rule_id as RuleId];
  return {
    index: req.index,
    confirmed: true,
    classification: req.rule_id.toLowerCase(),
    headline: prose.headline,
    plain_english: prose.plain_english,
    why_it_matters: prose.why_it_matters,
    worst_case_note: "mock worst case",
    one_way: (rule?.asymmetry ?? 1) >= 1.25,
    has_cap: false,
    extracted_values: { days: null, multiple: null, amount_cents: null, percent: null },
    confidence: "high",
    ...over,
  };
}

/** The decision half of `mockAnswer`, for the decision pass. */
export function mockDecision(req: ClassificationRequest, over: Partial<Classification> = {}): Decision {
  const { headline, plain_english, why_it_matters, worst_case_note, ...decision } = mockAnswer(req, over);
  void headline, plain_english, why_it_matters, worst_case_note;
  return decision;
}

/** The prose half of `mockAnswer`, for the prose pass. */
export function mockProse(req: ClassificationRequest, over: Partial<Classification> = {}): Prose {
  const a = mockAnswer(req, over);
  return { index: a.index, headline: a.headline, plain_english: a.plain_english, why_it_matters: a.why_it_matters, worst_case_note: a.worst_case_note };
}

export interface MockClassifierOptions {
  /** Per-request overrides (e.g. reject a rule, extract a fee). */
  answer?: (req: ClassificationRequest) => Partial<Classification>;
}

/**
 * A `Classifier` that answers every batch offline and records what it was
 * asked.
 *
 * Which pass is asking is read off the system prompt, which is the one
 * signal that is always present. The batch is not enough: `decided` is
 * optional, because at the unlock moment the decision may no longer be in
 * the cache, and a mock that guessed from its absence would answer the
 * prose pass with a decision and fail every batch.
 */
export function createMockClassifier(options: MockClassifierOptions = {}): Classifier & { calls: ClassificationRequest[][] } {
  const calls: ClassificationRequest[][] = [];
  return {
    calls,
    async complete(system, user) {
      const batch = JSON.parse(user) as (ClassificationRequest | ProseRequest)[];
      calls.push(batch);
      const isProse = system === PROSE_SYSTEM_PROMPT;
      return JSON.stringify(batch.map((r) => (isProse ? mockProse(r, options.answer?.(r) ?? {}) : mockDecision(r, options.answer?.(r) ?? {}))));
    },
  };
}

/** Whether a built request carries the prose pass's system prompt. */
function isProsePrompt(params: Anthropic.MessageCreateParamsNonStreaming): boolean {
  const system = params.system;
  if (typeof system === "string") return system === PROSE_SYSTEM_PROMPT;
  return Array.isArray(system) && system.some((b) => b.type === "text" && b.text === PROSE_SYSTEM_PROMPT);
}

export interface FakeAnthropicClient extends MessagesClient {
  /** Every request the fake received, in order. */
  requests: Anthropic.MessageCreateParamsNonStreaming[];
}

/** Build an SDK-shaped `Message` around a text body. */
export function fakeMessage(text: string, over: Partial<Anthropic.Message> = {}): Anthropic.Message {
  return {
    id: "msg_fake",
    type: "message",
    role: "assistant",
    model: "claude-fake",
    content: [{ type: "text", text, citations: null }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    ...over,
  } as Anthropic.Message;
}

/**
 * A fake SDK client. `respond` sees the batch parsed from the user message
 * and returns the text body (default: `mockAnswer` for each item) or a full
 * `Message` for stop-reason tests.
 */
export function createFakeAnthropicClient(
  respond: (batch: ClassificationRequest[], params: Anthropic.MessageCreateParamsNonStreaming) => string | Anthropic.Message = (batch, params) =>
    // Answers whichever pass asked, read off the system prompt.
    JSON.stringify(batch.map((r) => (isProsePrompt(params) ? mockProse(r) : mockDecision(r)))),
): FakeAnthropicClient {
  const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  return {
    requests,
    messages: {
      async create(params) {
        requests.push(params);
        const first = params.messages[0];
        const user = first !== undefined && typeof first.content === "string" ? first.content : "[]";
        const batch = JSON.parse(user) as ClassificationRequest[];
        const out = respond(batch, params);
        return typeof out === "string" ? fakeMessage(out) : out;
      },
    },
  };
}
