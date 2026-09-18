/**
 * The risk meter.
 *
 * A port of the meter block in web/index.html. The bar is labelled for a
 * screen reader with the same number it shows, and the sentence under it is
 * the band's, not a sentence this component decides.
 */
import { BAND_ORDER, BAND_SENTENCE, BAND_SHORT } from "@/lib/bands";
import type { AnonScore, ScoreResult } from "@inspectmylease/engine";

/** Only the parts a meter needs, so it serves the gated and paid views alike. */
export function Meter({ score }: { score: Pick<ScoreResult | AnonScore, "overall" | "band"> }) {
  const pct = Math.min(100, Math.max(0, score.overall));
  return (
    <div className={`meter band-${score.band}`} id="meter">
      <div className="bar" role="img" aria-label={`Risk ${score.overall} out of 100`}>
        <div className="fill" style={{ width: `${pct}%` }} />
      </div>
      <div className="scale" aria-hidden="true">
        {BAND_ORDER.map((b) => (
          <span key={b}>{BAND_SHORT[b]}</span>
        ))}
      </div>
      <p className="sentence">{BAND_SENTENCE[score.band]}</p>
      <p className="number">Risk level {score.overall} out of 100, where 0 is an ordinary lease.</p>
    </div>
  );
}
