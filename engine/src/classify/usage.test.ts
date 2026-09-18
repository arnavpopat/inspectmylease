/**
 * What a classification cost.
 *
 * These numbers decide whether splitting the classification pass is worth
 * doing, so the thing they must not do is flatter us: an uncounted call, a
 * dropped cache field or a refusal counted as free would all make output
 * look like a smaller share of the bill than it is.
 */
import { describe, expect, it } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { createAnthropicClassifier } from "./anthropic";
import { createFakeAnthropicClient, fakeMessage, mockAnswer, createMockClassifier } from "./mock";
import { EMPTY_USAGE, addUsage, formatUsage, inputTokens, usageSince } from "./usage";
import type { ClassificationRequest, TokenUsage } from "./types";

const usage = (over: Partial<Anthropic.Usage>): Anthropic.Usage =>
  ({ input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...over }) as Anthropic.Usage;

const answers = (batch: ClassificationRequest[]): string => JSON.stringify(batch.map((r) => mockAnswer(r)));
const REQUEST: ClassificationRequest = { index: 0, rule_id: "ENTRY_NO_NOTICE", rule_note: "", context_before: "", span: "x", context_after: "" };
const USER = JSON.stringify([REQUEST]);

describe("the Anthropic classifier counts what it spent", () => {
  it("starts at zero and accumulates across calls", async () => {
    const client = createFakeAnthropicClient((batch) =>
      fakeMessage(answers(batch), { usage: usage({ input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 5 }) }),
    );
    const c = createAnthropicClassifier({ client });
    expect(c.usage!()).toEqual(EMPTY_USAGE);

    await c.complete("SYS", USER);
    await c.complete("SYS", USER);
    expect(c.usage!()).toEqual({ input_tokens: 200, output_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 10, calls: 2 });
  });

  it("keeps the input halves apart, because they are billed at different rates", async () => {
    const client = createFakeAnthropicClient((batch) =>
      fakeMessage(answers(batch), { usage: usage({ input_tokens: 10, cache_creation_input_tokens: 400, cache_read_input_tokens: 0, output_tokens: 7 }) }),
    );
    const c = createAnthropicClassifier({ client });
    await c.complete("SYS", USER);
    const u = c.usage!();
    expect(u.cache_creation_input_tokens).toBe(400);
    expect(u.input_tokens).toBe(10);
    expect(inputTokens(u)).toBe(410);
  });

  it("counts a refusal and a truncation, which are generated and billed even though they throw", async () => {
    for (const stop of ["refusal", "max_tokens"] as const) {
      const client = createFakeAnthropicClient(() => fakeMessage("", { stop_reason: stop, usage: usage({ input_tokens: 90, output_tokens: 8192 }) }));
      const c = createAnthropicClassifier({ client });
      await expect(c.complete("SYS", USER)).rejects.toThrow();
      expect(c.usage!()).toMatchObject({ input_tokens: 90, output_tokens: 8192, calls: 1 });
    }
  });

  it("counts the call even when the response carries no usage block", async () => {
    const client = createFakeAnthropicClient((batch) => fakeMessage(answers(batch), { usage: undefined as unknown as Anthropic.Usage }));
    const c = createAnthropicClassifier({ client });
    await c.complete("SYS", USER);
    expect(c.usage!()).toEqual({ ...EMPTY_USAGE, calls: 1 });
  });

  it("hands out a copy, so a reading cannot be edited from outside", async () => {
    const client = createFakeAnthropicClient((batch) => fakeMessage(answers(batch), { usage: usage({ input_tokens: 5, output_tokens: 1 }) }));
    const c = createAnthropicClassifier({ client });
    await c.complete("SYS", USER);
    const snapshot = c.usage!();
    snapshot.input_tokens = 999_999;
    expect(c.usage!().input_tokens).toBe(5);
  });
});

describe("the offline mock reports nothing rather than zero", () => {
  it("has no usage() at all, so a measurement cannot silently be of the mock", () => {
    // Zeros here would read as "an analysis is free", which is the one
    // wrong answer this measurement could produce.
    expect(createMockClassifier().usage).toBeUndefined();
  });
});

describe("usage arithmetic", () => {
  const a: TokenUsage = { input_tokens: 10, output_tokens: 2, cache_creation_input_tokens: 3, cache_read_input_tokens: 4, calls: 1 };
  const b: TokenUsage = { input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 30, cache_read_input_tokens: 40, calls: 2 };

  it("adds every field", () => {
    expect(addUsage(a, b)).toEqual({ input_tokens: 110, output_tokens: 22, cache_creation_input_tokens: 33, cache_read_input_tokens: 44, calls: 3 });
  });

  it("takes one lease's share out of a running total", () => {
    expect(usageSince(a, addUsage(a, b))).toEqual(b);
    expect(usageSince(a, a)).toEqual({ ...EMPTY_USAGE });
  });

  it("sums the input side across all three prices for the ratio", () => {
    expect(inputTokens(a)).toBe(17);
    expect(inputTokens({ ...EMPTY_USAGE })).toBe(0);
  });

  it("formats a line, and says n/a rather than dividing by no output", () => {
    expect(formatUsage(b)).toContain("in 170");
    expect(formatUsage(b)).toContain("out 20");
    expect(formatUsage(b)).toContain("8.5:1");
    expect(formatUsage({ ...EMPTY_USAGE, input_tokens: 5, calls: 1 })).toContain("in:out n/a");
  });
});
