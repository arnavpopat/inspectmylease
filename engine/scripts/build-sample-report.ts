/**
 * build-sample-report.ts — generate the sample report shown to someone who
 * has not paid.
 *
 *   npx tsx scripts/build-sample-report.ts [--llm=off|mock|anthropic] [<lease file>]
 *
 * The output is a real report: the same pipeline, the same prose, the same
 * scoring the product runs on anyone's lease. It is not a mockup, and it is
 * not written by hand. Both passes run, because this page exists to show
 * what a PAID report reads like — a sample carrying template prose would
 * advertise the wrong product. What it is not is anyone's actual lease — every
 * identifying string is masked on the way out, and the default input is the
 * fixture rather than a document a person sent us.
 *
 * Writes web/sample-report.json, which the front end loads at /sample.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { applyContextGates, assemble } from "../src/analyze";
import { cacheNamespace, classifyCandidates, writeProse, type ClassificationOutcome, type Classifier, type Prose } from "../src/classify";
import { createAnthropicClassifier, DEFAULT_MODEL } from "../src/classify/anthropic";
import { createMockClassifier } from "../src/classify/mock";
import { extract } from "../src/extract";
import { runPatternPass } from "../src/pattern-pass";
import { redactDeep } from "../src/redact";
import { assembleResult } from "../src/result";
import type { AnalysisResult, Flag, LeaseContext } from "../src/types";

const args = process.argv.slice(2);
const llmArg = (args.find((a) => a.startsWith("--llm="))?.split("=")[1] ?? "off") as "off" | "mock" | "anthropic";
const input = args.find((a) => !a.startsWith("--")) ?? fileURLToPath(new URL("../test/fixtures/hostile-lease.txt", import.meta.url));
const out = fileURLToPath(new URL("../../web/sample-report.json", import.meta.url));

// One value for the client and for both cache namespaces. Deriving them
// separately is how a namespace ends up naming a model that never answered.
const model = process.env["ANTHROPIC_MODEL"] ?? DEFAULT_MODEL;

function classifier(): Classifier | null {
  if (llmArg === "mock") return createMockClassifier();
  if (llmArg === "anthropic") {
    if (!process.env["ANTHROPIC_API_KEY"]) throw new Error("--llm=anthropic needs ANTHROPIC_API_KEY in the environment.");
    return createAnthropicClassifier({ model });
  }
  return null;
}

const context: LeaseContext = {
  state: null, city: null, lease_type: "direct", monthly_rent_cents: 195_000, deposit_cents: 390_000,
  term_months: 12, tenant_count: 1, already_signed: false, move_in_date: null,
};

async function main(): Promise<void> {
  const bytes = new Uint8Array(readFileSync(resolve(input)));
  const ext = extname(input).toLowerCase();
  const source = ext === ".pdf" ? { kind: "pdf" as const, bytes } : ext === ".docx" ? { kind: "docx" as const, bytes } : { kind: "text" as const, text: new TextDecoder().decode(bytes) };

  const extracted = await extract(source);
  const document = { ...extracted.document, master_lease_attached: false };
  const candidates = applyContextGates(runPatternPass(extracted.text), context, document);

  const namespaceFor = (pass: "decision" | "prose"): string => cacheNamespace(llmArg === "mock" ? "mock" : model, pass);

  let classifications: ReadonlyMap<string, ClassificationOutcome> | undefined;
  let prose: ReadonlyMap<string, Prose> | undefined;
  const c = classifier();
  if (c !== null) {
    classifications = await classifyCandidates(candidates, extracted.text, c, { cacheNamespace: namespaceFor("decision") });
    // Pass 2, the one someone pays for. Without it this page would show the
    // free view while claiming to be the report.
    prose = await writeProse(candidates, extracted.text, classifications, c, { cacheNamespace: namespaceFor("prose") });
  }

  const assembled = assemble(candidates, {
    text: extracted.text,
    context,
    document,
    ...(classifications !== undefined ? { classifications } : {}),
    ...(prose !== undefined ? { prose } : {}),
  });
  const result: AnalysisResult = assembleResult({
    context, document, flags: assembled.flags as Flag[], missing: [], score: assembled.score,
  });

  // A fixed id and timestamp, so rebuilding the sample does not churn the
  // file and so the page never looks like it was generated for the reader.
  const sample = redactDeep({ ...result, analysis_id: "00000000-0000-0000-0000-000000000000", created_at: "2026-01-01T00:00:00.000Z" });
  writeFileSync(out, `${JSON.stringify(sample, null, 2)}\n`);
  console.log(`wrote ${out}`);
  console.log(`  source ${input}  llm=${llmArg}`);
  console.log(`  score ${result.score.overall} (${result.score.band})  ${result.flags.length} findings`);
  if (prose !== undefined) console.log(`  model prose on ${prose.size} of ${result.flags.length} findings`);
}

await main();
