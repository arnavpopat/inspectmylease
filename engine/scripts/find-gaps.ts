/**
 * find-gaps.ts — DEVELOPMENT ONLY. What is the rule table missing?
 *
 *   npx tsx scripts/find-gaps.ts [--llm=anthropic|mock] <file>...
 *
 * Reads each lease in full with the model, then subtracts everything the
 * rules already flag. What prints is a to-do list: clauses a tenant should
 * know about that this engine currently says nothing about.
 *
 * This never runs in the product. It costs roughly one pass over the whole
 * document per lease, which is why it is a script and not a route.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { createAnthropicClassifier } from "../src/classify/anthropic";
import { createMockClassifier } from "../src/classify/mock";
import type { Classifier } from "../src/classify";
import { extract } from "../src/extract";
import { findGaps, type GapFinding } from "../src/gaps";
import { runPatternPass } from "../src/pattern-pass";

const args = process.argv.slice(2);
const llmArg = (args.find((a) => a.startsWith("--llm="))?.split("=")[1] ?? "anthropic") as "anthropic" | "mock";
const files = args.filter((a) => !a.startsWith("--"));
if (files.length === 0) {
  console.error("usage: npx tsx scripts/find-gaps.ts [--llm=anthropic|mock] <file>...");
  process.exit(2);
}
if (llmArg === "anthropic" && !process.env["ANTHROPIC_API_KEY"]) {
  console.error("ANTHROPIC_API_KEY is not set");
  process.exit(2);
}
const classifier: Classifier = llmArg === "mock" ? createMockClassifier() : createAnthropicClassifier();

const report: Record<string, GapFinding[]> = {};
const missedByRule = new Map<string, number>();

for (const file of files) {
  const name = basename(file);
  const ext = extname(file).toLowerCase();
  const source = ext === ".txt" ? { kind: "text" as const, text: readFileSync(file, "utf8") } : { kind: "auto" as const, bytes: new Uint8Array(readFileSync(file)), filename: name };
  const { text } = await extract(source);
  const candidates = runPatternPass(text);
  process.stderr.write(`[${name}] ${candidates.length} clauses already flagged by rules; reading the whole lease…\n`);

  const gaps = await findGaps(text, candidates, classifier, {
    onChunk: (i) => process.stderr.write(`  chunk ${i.chunk + 1}/${i.of}: ${i.found} findings\n`),
  });
  const missed = gaps.filter((g) => !g.covered);
  report[name] = gaps;

  console.log(`\n${"=".repeat(74)}\n${name}`);
  console.log(`model found ${gaps.length}, of which ${gaps.length - missed.length} are already covered by a rule\n`);
  console.log(`NOT COVERED BY ANY RULE (${missed.length}):`);
  for (const g of missed) {
    missedByRule.set(g.suggested_rule, (missedByRule.get(g.suggested_rule) ?? 0) + 1);
    console.log(`\n  [${g.suggested_rule}]  ${g.concern}`);
    console.log(`      "${g.quote}"`);
  }
}

if (missedByRule.size > 0) {
  console.log(`\n${"=".repeat(74)}\nSUGGESTED RULES, most-seen first`);
  for (const [rule, count] of [...missedByRule.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(count).padStart(2)} lease(s)  ${rule}`);
  }
}
writeFileSync("test/corpus/gaps.json", JSON.stringify(report, null, 2));
console.log("\nfull detail written to test/corpus/gaps.json");
