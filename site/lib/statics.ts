/**
 * lib/statics.ts — finding the files that are not code.
 *
 * `import.meta.url` is the obvious way to locate a sibling file and the
 * wrong one here: Next compiles these modules into .next/server/, so a path
 * relative to the source file resolves somewhere that does not exist once
 * built. It fails at runtime, in production, as a page that renders its own
 * "not available" branch — which is exactly how it was found.
 *
 * `process.cwd()` is the Next app's own directory whether it is running from
 * source or from a build, so everything is resolved from there.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Repo-root-relative, since web/ sits beside site/ rather than inside it. */
const fromRepoRoot = (...parts: string[]): string => join(process.cwd(), "..", ...parts);

/** A file that is allowed to be missing. Returns undefined rather than throwing. */
export function optionalFile(...parts: string[]): string | undefined {
  try {
    return readFileSync(fromRepoRoot(...parts), "utf8");
  } catch {
    return undefined;
  }
}

/**
 * The sample report, built by engine/scripts/build-sample-report.ts.
 * Missing it costs the /sample page and nothing else, so it must never stop
 * a deployment.
 */
export const sampleReport = (): string | undefined => optionalFile("web", "sample-report.json");
