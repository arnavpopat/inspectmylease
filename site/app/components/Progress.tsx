/**
 * Step 2 of 2, while the engine runs.
 *
 * The named stages come from the server's own progress events, so the page
 * cannot claim progress the engine has not made. They say what is happening
 * rather than how far along it is, because a percentage here would be
 * invented.
 */
import { STEP_LABEL, STEP_ORDER, type ProgressStep } from "@/lib/analyze";

export function Progress({ step }: { step: ProgressStep }) {
  const at = STEP_ORDER.indexOf(step);
  return (
    <section id="progress" className="panel" aria-live="polite" aria-labelledby="progress-title">
      <p className="step-label" id="progress-title">
        Step 2 of 2 · Checking your lease
      </p>
      <p>This usually takes under a minute.</p>
      <ol className="steps">
        {STEP_ORDER.map((s, i) => (
          <li key={s} data-step={s} className={i < at ? "done" : i === at ? "active" : ""}>
            {STEP_LABEL[s]}
          </li>
        ))}
      </ol>
    </section>
  );
}
