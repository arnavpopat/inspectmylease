/**
 * A report, paid or gated.
 *
 * Order matters here, and it is the old page's order. A reader who has not
 * paid should be able to see the score, how many problems there are, and
 * what it costs to read them, without scrolling. Everything that is not
 * that — the disclaimer, the buttons, the permalink — sits below.
 *
 * Whether the findings themselves are present is not this component's
 * decision: the server gates the result before it is sent, and a gated one
 * simply has no `flags` to render.
 */
import { isGated, type GatedResult } from "@inspectmylease/engine";
import { FlagCard } from "./FlagCard";
import { Meter } from "./Meter";
import { Tally } from "./Tally";
import { checksLine, countLine, groupFlags } from "@/lib/report";

export function Report({ analysis }: { analysis: GatedResult }) {
  const gated = isGated(analysis);
  const groups = gated ? [] : groupFlags(analysis.flags);
  // Both views count the same way — each kind of problem once, however often
  // the lease repeats it — so the number a reader pays for is the number they
  // were shown. The gated side gets it from the server rather than recounting.
  const findingCount = gated ? analysis.finding_count : groups.length;
  const checksRun = gated ? analysis.checks_run : undefined;

  return (
    <section id="results" aria-labelledby="results-title">
      {/* One line, opened by whoever wants it. The full text is four lines of
          small print and it used to push the score itself off the screen. */}
      <details className="disclaimer">
        <summary>This is information, not legal advice.</summary>
        <p>{analysis.disclaimer}</p>
      </details>

      {analysis.summary.lease_kind_warning && (
        <div className="notice" role="status">
          {analysis.summary.lease_kind_warning}
        </div>
      )}
      {analysis.summary.reliability_warning && (
        <div className="banner" role="alert">
          {analysis.summary.reliability_warning}
        </div>
      )}

      <Meter score={analysis.score} />

      <p className="verdict">{analysis.summary.verdict_line}</p>

      <h2 className="count-line" id="results-title">
        {countLine(findingCount)}
      </h2>
      {checksRun ? <p className="checks-line">{checksLine(checksRun)}</p> : null}

      {gated ? (
        <Tally counts={analysis.level_counts} />
      ) : (
        <div className="flags">
          {groups.map((g) => (
            <FlagCard key={g.primary.id} group={g} />
          ))}
        </div>
      )}
    </section>
  );
}
