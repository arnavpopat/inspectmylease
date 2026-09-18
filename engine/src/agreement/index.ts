/**
 * agreement/index.ts — DEVELOPMENT ONLY. Never import this from the pipeline,
 * the API, or anything a user can reach. A test enforces that.
 *
 * Compares two corpus runs over the same leases, clause by clause, to answer
 * one question: would a cheaper model make the same calls?
 *
 * The decision fields — `confirmed` above all — are the product. They set the
 * flag list, the score and the band; the prose only describes what they
 * already decided. So swapping the model that produces them is not a cost
 * change with a quality footnote, it is a change to what the analysis says.
 * The golden fixtures cannot catch it, because they lock the pattern-only
 * path and never call a model. This is the instrument that can.
 *
 * Nothing here is scored and nothing here reaches a user. Output is evidence
 * for a decision about which model to run.
 */

/** One candidate as `scripts/run-corpus.ts` dumps it. */
export interface DumpCandidate {
  rule_id: string;
  start: number;
  excerpt: string;
  outcome: DumpOutcome | null;
}

export type DumpOutcome =
  | { kind: "classified"; classification: DumpClassification }
  | { kind: "fallback"; reason: string; detail: string | null };

export interface DumpClassification {
  confirmed: boolean;
  classification: string;
  confidence: string;
  extracted_values: Record<string, number | null>;
}

export interface DumpScore {
  overall: number;
  band: string;
}

export interface LeaseRun {
  score: DumpScore;
  candidates: readonly DumpCandidate[];
}

/** A whole run, keyed by lease file name. */
export type RunDump = Record<string, LeaseRun>;

/** Why one clause came out differently. */
export type DisagreementKind =
  /** Both models answered; they disagree on whether the clause is a problem. */
  | "confirmed"
  /** Both confirmed, but read different numbers out of the clause. */
  | "values"
  /** One model answered and the other fell back to templates. */
  | "fallback";

export interface Disagreement {
  lease: string;
  rule_id: string;
  start: number;
  kind: DisagreementKind;
  /** Trimmed to keep a report readable; the dump holds the full text. */
  excerpt: string;
  baseline: string;
  candidate: string;
}

export interface LeaseAgreement {
  lease: string;
  /** Clauses where both runs produced a decision. Only these can agree or disagree. */
  compared: number;
  agreed: number;
  /** Baseline said yes, the candidate said no: a flag the cheaper model would drop. */
  lostFlags: number;
  /** Baseline said no, the candidate said yes: a flag it would invent. */
  addedFlags: number;
  /** Clauses one run classified and the other could not. */
  fallbackOnly: number;
  /** Candidates present in one run and not the other; a non-zero count invalidates the comparison. */
  unmatched: number;
  baseline: DumpScore;
  candidate: DumpScore;
  bandChanged: boolean;
  disagreements: Disagreement[];
}

export interface AgreementReport {
  leases: readonly LeaseAgreement[];
  compared: number;
  agreed: number;
  /** Share of shared clauses where both runs made the same confirm/reject call, 0-1. */
  rate: number;
  lostFlags: number;
  addedFlags: number;
  valueMismatches: number;
  bandChanges: number;
  unmatched: number;
  /** Leases in one run and not the other. Nothing about them is comparable. */
  leasesOnlyInBaseline: readonly string[];
  leasesOnlyInCandidate: readonly string[];
}

const key = (c: DumpCandidate): string => `${c.rule_id}:${c.start}`;
const EXCERPT_CHARS = 160;

const trim = (s: string): string => {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length <= EXCERPT_CHARS ? flat : `${flat.slice(0, EXCERPT_CHARS)}…`;
};

const decisionOf = (o: DumpOutcome | null): DumpClassification | null => (o !== null && o.kind === "classified" ? o.classification : null);

/** `days=30 multiple=null` — only the values actually read, in a stable order. */
function valueSummary(v: Record<string, number | null>): string {
  const parts = Object.keys(v)
    .sort()
    .filter((k) => v[k] !== null && v[k] !== undefined)
    .map((k) => `${k}=${String(v[k])}`);
  return parts.length === 0 ? "(none)" : parts.join(" ");
}

function sameValues(a: Record<string, number | null>, b: Record<string, number | null>): boolean {
  return valueSummary(a) === valueSummary(b);
}

/**
 * Compare one lease.
 *
 * Candidates are matched on rule and position, which the pattern pass fixes
 * deterministically, so anything unmatched means the two runs did not see the
 * same document and the numbers below cannot be trusted.
 */
export function compareLease(lease: string, baseline: LeaseRun, candidate: LeaseRun): LeaseAgreement {
  const theirs = new Map(candidate.candidates.map((c) => [key(c), c]));
  const seen = new Set<string>();

  let compared = 0;
  let agreed = 0;
  let lostFlags = 0;
  let addedFlags = 0;
  let fallbackOnly = 0;
  let unmatched = 0;
  const disagreements: Disagreement[] = [];

  for (const mine of baseline.candidates) {
    const k = key(mine);
    const other = theirs.get(k);
    if (other === undefined) {
      unmatched += 1;
      continue;
    }
    seen.add(k);

    const a = decisionOf(mine.outcome);
    const b = decisionOf(other.outcome);
    const common = { lease, rule_id: mine.rule_id, start: mine.start, excerpt: trim(mine.excerpt) };

    if (a === null || b === null) {
      // One side has no opinion to compare. Not a disagreement about the
      // lease, but a model that falls back more often is still worse.
      if (a !== null || b !== null) {
        fallbackOnly += 1;
        disagreements.push({
          ...common,
          kind: "fallback",
          baseline: a === null ? `fallback(${mine.outcome?.kind === "fallback" ? mine.outcome.reason : "none"})` : `confirmed=${String(a.confirmed)}`,
          candidate: b === null ? `fallback(${other.outcome?.kind === "fallback" ? other.outcome.reason : "none"})` : `confirmed=${String(b.confirmed)}`,
        });
      }
      continue;
    }

    compared += 1;
    if (a.confirmed !== b.confirmed) {
      if (a.confirmed) lostFlags += 1;
      else addedFlags += 1;
      disagreements.push({ ...common, kind: "confirmed", baseline: `confirmed=${String(a.confirmed)} (${a.confidence})`, candidate: `confirmed=${String(b.confirmed)} (${b.confidence})` });
      continue;
    }

    agreed += 1;
    // Same call, different reading of the numbers. Those drive exposure and
    // per-flag severity, so a match on `confirmed` alone is not a match.
    if (a.confirmed && !sameValues(a.extracted_values, b.extracted_values)) {
      disagreements.push({ ...common, kind: "values", baseline: valueSummary(a.extracted_values), candidate: valueSummary(b.extracted_values) });
    }
  }

  for (const k of theirs.keys()) if (!seen.has(k)) unmatched += 1;

  return {
    lease,
    compared,
    agreed,
    lostFlags,
    addedFlags,
    fallbackOnly,
    unmatched,
    baseline: baseline.score,
    candidate: candidate.score,
    bandChanged: baseline.score.band !== candidate.score.band,
    disagreements,
  };
}

/** Compare two whole runs. Leases missing from either side are reported, never silently skipped. */
export function compareRuns(baseline: RunDump, candidate: RunDump): AgreementReport {
  const shared = Object.keys(baseline).filter((k) => k in candidate);
  const leases = shared.map((name) => compareLease(name, baseline[name]!, candidate[name]!));

  const sum = (pick: (l: LeaseAgreement) => number): number => leases.reduce((n, l) => n + pick(l), 0);
  const compared = sum((l) => l.compared);
  const agreed = sum((l) => l.agreed);

  return {
    leases,
    compared,
    agreed,
    rate: compared === 0 ? 0 : agreed / compared,
    lostFlags: sum((l) => l.lostFlags),
    addedFlags: sum((l) => l.addedFlags),
    valueMismatches: sum((l) => l.disagreements.filter((d) => d.kind === "values").length),
    bandChanges: leases.filter((l) => l.bandChanged).length,
    unmatched: sum((l) => l.unmatched),
    leasesOnlyInBaseline: Object.keys(baseline).filter((k) => !(k in candidate)),
    leasesOnlyInCandidate: Object.keys(candidate).filter((k) => !(k in baseline)),
  };
}

/** The report as lines of text, for a terminal. */
export function formatReport(report: AgreementReport, baselineLabel: string, candidateLabel: string): string {
  const out: string[] = [];
  const pct = (n: number): string => `${(n * 100).toFixed(1)}%`;

  out.push(`baseline:  ${baselineLabel}`);
  out.push(`candidate: ${candidateLabel}`);
  out.push("");
  out.push("lease | clauses compared | agreed | lost | added | band");
  for (const l of report.leases) {
    const band = l.bandChanged ? `${l.baseline.band} -> ${l.candidate.band}  ** CHANGED **` : l.baseline.band;
    out.push(`${l.lease} | ${l.compared} | ${l.agreed} (${pct(l.compared === 0 ? 0 : l.agreed / l.compared)}) | ${l.lostFlags} | ${l.addedFlags} | ${band}  (${l.baseline.overall} -> ${l.candidate.overall})`);
  }

  out.push("");
  out.push(`agreement: ${report.agreed}/${report.compared} = ${pct(report.rate)}`);
  out.push(`flags the candidate would drop: ${report.lostFlags}`);
  out.push(`flags the candidate would add:  ${report.addedFlags}`);
  out.push(`same call, different numbers:    ${report.valueMismatches}`);
  out.push(`leases whose band moved:         ${report.bandChanges} of ${report.leases.length}`);

  if (report.unmatched > 0) {
    out.push("");
    out.push(`WARNING: ${report.unmatched} candidate(s) appear in only one run. The two runs did not see the same document set, so the numbers above are not a like-for-like comparison.`);
  }
  for (const l of report.leasesOnlyInBaseline) out.push(`WARNING: ${l} is in the baseline only, and was not compared.`);
  for (const l of report.leasesOnlyInCandidate) out.push(`WARNING: ${l} is in the candidate only, and was not compared.`);

  const all = report.leases.flatMap((l) => l.disagreements);
  if (all.length > 0) {
    out.push("");
    out.push(`disagreements (${all.length}):`);
    for (const kind of ["confirmed", "values", "fallback"] as const) {
      const of = all.filter((d) => d.kind === kind);
      if (of.length === 0) continue;
      out.push(`  ${kind} (${of.length}):`);
      for (const d of of) {
        out.push(`    ${d.lease} ${d.rule_id}@${d.start}`);
        out.push(`      baseline:  ${d.baseline}`);
        out.push(`      candidate: ${d.candidate}`);
        out.push(`      "${d.excerpt}"`);
      }
    }
  }
  return out.join("\n");
}
