/**
 * @inspectmylease/engine — public surface.
 */
export * from "./types";
export { RULES, PRECEDENCE, type RuleDefinition, type RuleId } from "./rules";
export { PATTERNS, type PatternId } from "./patterns";
export { runPatternPass, type Candidate } from "./pattern-pass";
export * from "./scoring";
export { computeExposure, EXPOSURE_MODELS, type ExposureModel, type ExtractedValues } from "./exposure";
export { analyzeText, analyzeDocument, writeReportProse, applyContextGates, buildFlag, assemble, type AnalyzeInput, type AnalyzeOutput } from "./analyze";
export * from "./classify";
export { createAnthropicClassifier, buildRequest, DEFAULT_MODEL, type AnthropicClassifierOptions, type MessagesClient } from "./classify/anthropic";
export { createMockClassifier, createFakeAnthropicClient, mockAnswer, mockDecision, mockProse } from "./classify/mock";
export { PROSE_TEMPLATES, type ProseTemplate } from "./prose/templates";
export * from "./extract";
export { redactText, redactDeep } from "./redact";
export * from "./result";
export * from "./pipeline";
export { uuidv7, UUID_V7, type IdSource } from "./ids";
export { flagId, sha256Hex, utf8Bytes } from "./sha256";
export {
  gateResult,
  isCleanResult,
  isUnreliableEmptyResult,
  isPurchasable,
  isGated,
  distinctByRule,
  countByLevel,
  teaserFor,
  flagLevel,
  CHECKS_RUN,
  CLEAN_MIN_CONFIDENCE,
  MISSING_CLEAN_THRESHOLD,
  type AnonResult,
  type AnonScore,
  type AnonSummary,
  type FlagLevel,
  type LevelCounts,
  type GatedResult,
  type ViewerTier,
} from "./gate";
export { detectLeaseKind, leaseKindWarning, type LeaseKind, type LeaseKindResult } from "./lease-kind";
