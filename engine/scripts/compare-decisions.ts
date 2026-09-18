/**
 * compare-decisions.ts — would a different model make the same calls?
 *
 *   npx tsx scripts/compare-decisions.ts <baseline.json> <candidate.json>
 *
 * Both files are dumps written by scripts/run-corpus.ts over the same leases.
 * To produce a pair:
 *
 *   npx tsx scripts/run-corpus.ts --llm=anthropic --no-cache \
 *     --out=test/corpus/results-sonnet-4-6.json test/corpus/*.pdf
 *   npx tsx scripts/run-corpus.ts --llm=anthropic --no-cache \
 *     --model=claude-haiku-4-5 --out=test/corpus/results-haiku-4-5.json test/corpus/*.pdf
 *
 * Exits 1 when any lease changes band, so this can gate a model swap: the
 * band is what a reader is actually shown, and a swap that moves it is a
 * product change however good the agreement rate looks.
 */
import { readFileSync } from "node:fs";
import { compareRuns, formatReport, type RunDump } from "../src/agreement";

const [baselinePath, candidatePath] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (baselinePath === undefined || candidatePath === undefined) {
  console.error("usage: npx tsx scripts/compare-decisions.ts <baseline.json> <candidate.json>");
  process.exit(2);
}

const load = (p: string): RunDump => {
  try {
    return JSON.parse(readFileSync(p, "utf8")) as RunDump;
  } catch (e) {
    console.error(`could not read ${p}: ${(e as Error).message}`);
    process.exit(2);
  }
};

const report = compareRuns(load(baselinePath), load(candidatePath));
console.log(formatReport(report, baselinePath, candidatePath));

if (report.compared === 0) {
  console.error("\nnothing was comparable: the two runs share no classified clause.");
  process.exit(2);
}
if (report.bandChanges > 0) process.exit(1);
