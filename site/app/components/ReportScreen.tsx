"use client";

/**
 * A report, plus whatever it takes to read the rest of it.
 *
 * Which state shows is not this component's judgement: the server has
 * already gated the result, and `meta.purchasable` says whether there is
 * anything to sell. A clean lease is free in full and offers nothing; an
 * unreadable document has nothing to price.
 *
 * A locked report shows its prices straight away. Making an account happens
 * after a plan is picked, inside the buying, rather than as a toll in front
 * of it — see Buy.
 */
import { useCallback, useState } from "react";
import type { AnalyzeEnvelope } from "@inspectmylease/api";
import { isGated } from "@inspectmylease/engine";
import { Buy } from "./Buy";
import { Report } from "./Report";
import { Waiting } from "./Waiting";

export function ReportScreen({ envelope, returningFromStripe }: { envelope: AnalyzeEnvelope; returningFromStripe?: boolean }) {
  const [waiting, setWaiting] = useState(returningFromStripe === true && isGated(envelope.analysis));

  // The report is on the server now, so the simplest correct refresh is to
  // ask for the page again rather than re-fetch and re-render by hand.
  const reload = useCallback(() => window.location.reload(), []);

  const { analysis, meta } = envelope;
  const locked = isGated(analysis);

  return (
    <main>
      <Report analysis={analysis} />

      {waiting && <Waiting analysisId={analysis.analysis_id} onPaid={reload} />}

      {/* Prices are shown to everyone with a locked report. The account
          step lives inside Buy, after a plan is picked. */}
      {!waiting && locked && meta.purchasable && <Buy analysisId={analysis.analysis_id} meta={meta} onUnlocked={reload} />}

      <p className="permalink">
        This report lives at <a href={meta.result_url}>its own link</a>. Keep it and you can come back to it.
      </p>

      {/* Never left on screen once it has done its job. */}
      {waiting && (
        <button type="button" className="linky" onClick={() => setWaiting(false)}>
          Show the payment options again
        </button>
      )}
    </main>
  );
}
