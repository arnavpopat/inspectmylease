/**
 * One finding, as a card.
 *
 * A direct port of `renderFlag` from web/index.html, including the order
 * things appear in and the exact wording of every label. The card leads with
 * what the clause does in plain English; the lease's own words sit behind a
 * disclosure, because the quote is evidence rather than the point.
 */
import { categoryLabel } from "@/lib/categories";
import { levelOf, placesLabel, totalPlacesLabel, type FlagGroup } from "@/lib/report";

export function FlagCard({ group }: { group: FlagGroup }) {
  const { primary: flag, others } = group;
  const level = levelOf(flag);
  const ask = flag.redline?.post_signing_note || flag.redline?.ask;

  return (
    <article className={`card ${level.key}`}>
      <div className="chips">
        <span className={`chip level-${level.key}`}>{level.label}</span>
        <span className="chip">{categoryLabel(flag.category)}</span>
        {others.length > 0 && <span className="chip repeat">In {totalPlacesLabel(others.length + 1)}</span>}
      </div>

      <h3>{flag.headline}</h3>
      <p>{flag.plain_english}</p>

      <details>
        <summary>{others.length ? `See the exact wording (${others.length + 1} places)` : "See the exact wording"}</summary>
        <blockquote>{flag.excerpt}</blockquote>

        {/* The same clause repeated across the addenda: shown, but not as
            separate findings, because the score counts each rule once. */}
        {others.length > 0 && (
          <>
            <p className="kicker">The lease says something similar in {placesLabel(others.length)}</p>
            {others.map((o) => (
              <blockquote key={o.id}>{o.excerpt}</blockquote>
            ))}
          </>
        )}

        {flag.deviation?.norm_note && (
          <>
            <p className="kicker">How this compares to most leases</p>
            <p>{flag.deviation.norm_note}</p>
          </>
        )}

        {ask && (
          <>
            <p className="kicker">{flag.redline?.post_signing_note ? "What you can do now" : "What you can ask for"}</p>
            <p>{ask}</p>
          </>
        )}
      </details>
    </article>
  );
}
