/**
 * pipeline.ts — SCHEMA.md §8 end to end, from bytes to `AnalysisResult`,
 * with named progress steps for a UI.
 *
 *   extracting  → text extraction and DocumentMeta (step 1)
 *   scanning    → pattern pass and context gates (steps 2, 3)
 *   classifying → LLM classification, only when a classifier is given (step 4)
 *   scoring     → exposure, scoring, rollup, summary (steps 5–7)
 *
 * The source bytes are read exactly once, by `extract`. This module keeps
 * no reference to them afterwards; callers that want to be thorough can
 * zero their buffer once this resolves (see `discardSource`).
 */

import { applyContextGates, assemble } from "./analyze";
import { classifyCandidates, type ClassificationCache, type ClassificationOutcome, type Classifier } from "./classify";
import { extract, type ExtractInput } from "./extract";
import type { IdSource } from "./ids";
import { detectLeaseKind, leaseKindWarning } from "./lease-kind";
import { runPatternPass } from "./pattern-pass";
import { assembleResult } from "./result";
import type { AnalysisResult, DocumentMeta, LeaseContext, MissingClause } from "./types";

export type ProgressStep = "extracting" | "scanning" | "classifying" | "scoring";
export const PROGRESS_STEPS: readonly ProgressStep[] = ["extracting", "scanning", "classifying", "scoring"];

export interface RunAnalysisInput {
  source: ExtractInput;
  context: LeaseContext;
  /** From the upload form; extraction cannot know it. */
  master_lease_attached: boolean;
  /** Null runs pattern-only (template prose, no model). */
  classifier: Classifier | null;
  /** From the missing-clause stage when it exists; defaults to none. */
  missing?: readonly MissingClause[];
  onProgress?: (step: ProgressStep) => void;
  /** Reuse of classification decisions across runs (§0.2). */
  cache?: ClassificationCache;
  /** Namespace for cache keys; pins the model and prompt version. */
  cacheNamespace?: string;
  ids?: IdSource;
}

export interface RunAnalysisOutput {
  result: AnalysisResult;
  document: DocumentMeta;
  classification_mode: "llm" | "pattern_only";
}

/** Overwrite a byte buffer so the lease does not linger in memory. */
export function discardSource(bytes: Uint8Array): void {
  bytes.fill(0);
}

export async function runAnalysis(input: RunAnalysisInput): Promise<RunAnalysisOutput> {
  const progress = input.onProgress ?? (() => {});

  progress("extracting");
  const extracted = await extract(input.source);
  const document: DocumentMeta = { ...extracted.document, master_lease_attached: input.master_lease_attached };
  const text = extracted.text;

  progress("scanning");
  const candidates = runPatternPass(text);
  const gated = applyContextGates(candidates, input.context, document);

  let classifications: ReadonlyMap<string, ClassificationOutcome> | undefined;
  if (input.classifier !== null) {
    progress("classifying");
    classifications = await classifyCandidates(gated, text, input.classifier, {
      ...(input.cache !== undefined ? { cache: input.cache } : {}),
      ...(input.cacheNamespace !== undefined ? { cacheNamespace: input.cacheNamespace } : {}),
    });
  }

  progress("scoring");
  const assembled = assemble(candidates, {
    text,
    context: input.context,
    document,
    missing: input.missing ?? [],
    ...(classifications !== undefined ? { classifications } : {}),
  });
  const result = assembleResult({
    context: input.context,
    document,
    flags: assembled.flags,
    missing: [...(input.missing ?? [])],
    score: assembled.score,
    lease_kind_warning: leaseKindWarning(detectLeaseKind(text)),
    ...(input.ids !== undefined ? { ids: input.ids } : {}),
  });
  return { result, document, classification_mode: input.classifier !== null ? "llm" : "pattern_only" };
}
