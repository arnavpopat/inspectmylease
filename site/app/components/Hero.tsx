/**
 * The hero: a real report, in markup.
 *
 * Not a screenshot. It is built from web/sample-report.json — the same file
 * /sample serves — so the score, the headlines and the quoted clauses are
 * genuinely ours rather than a designer's guess at what they might say. That
 * is the proof the brief asks for: it shows the outcome by being the
 * outcome, and it stays true when the product changes.
 *
 * Markup rather than an image means it is sharp at any size, readable to a
 * screen reader, and has no asset to keep in sync.
 *
 * It renders nothing at all if the sample has not been built. A landing page
 * missing its hero is a bad day; one showing a broken image is worse.
 */
import type { AnalysisResult } from "@inspectmylease/engine";
import { sampleReport } from "@/lib/statics";
import { categoryLabel } from "@/lib/categories";
import { levelOf } from "@/lib/report";
import { BAND_SENTENCE } from "@/lib/bands";

/** How many findings the hero shows before it starts to look like the report itself. */
const SHOWN = 2;

export function Hero() {
  const raw = sampleReport();
  if (raw === undefined) return null;

  let report: AnalysisResult;
  try {
    report = JSON.parse(raw) as AnalysisResult;
  } catch {
    return null;
  }

  const { score } = report;
  const shown = report.flags.slice(0, SHOWN);
  if (shown.length === 0) return null;

  return (
    <figure className="hero" aria-labelledby="hero-caption">
      <div className="hero-paper">
        <div className={`hero-meter band-${score.band}`}>
          <div className="hero-bar" role="img" aria-label={`Risk ${score.overall} out of 100`}>
            <div className="hero-fill" style={{ width: `${Math.min(100, Math.max(0, score.overall))}%` }} />
          </div>
          <p className="hero-score">
            <strong>{score.overall}</strong>
            <span>out of 100</span>
          </p>
          <p className="hero-sentence">{BAND_SENTENCE[score.band]}</p>
        </div>

        <ul className="hero-findings">
          {shown.map((f) => {
            const level = levelOf(f);
            return (
              <li key={f.id} className={`hero-finding ${level.key}`}>
                {/* The same wrapper the report cards use; it is what supplies
                    the gap between chips. */}
                <div className="chips">
                  <span className={`chip level-${level.key}`}>{level.label}</span>
                  <span className="chip">{categoryLabel(f.category)}</span>
                </div>
                <h3>{f.headline}</h3>
                <p>{f.plain_english}</p>
                <blockquote>{f.excerpt}</blockquote>
              </li>
            );
          })}
        </ul>

        {/* Says there is more without pretending to show it. */}
        <p className="hero-more">
          + {report.flags.length - shown.length} more findings in this report
        </p>
      </div>

      <figcaption className="hero-caption" id="hero-caption">
        A real report. The quotes are the lease&apos;s actual words.
      </figcaption>
    </figure>
  );
}
