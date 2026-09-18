"use client";

/**
 * The moment after paying.
 *
 * Stripe sends the reader back here, but the redirect grants nothing: the
 * webhook does, and it can land a moment later. This is that moment, said
 * out loud rather than left blank.
 *
 * When polling runs out it must never claim the payment failed. The money
 * may well have been taken, and the report unlocks at this same link
 * whenever the confirmation arrives — so that is what it says instead.
 */
import { useEffect, useState } from "react";
import { POLL_GIVE_UP_MS, POLL_MS, SLOW, WAITING, isPaid } from "@/lib/checkout";

export function Waiting({ analysisId, onPaid }: { analysisId: string; onPaid: () => void }) {
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    let live = true;
    const started = Date.now();

    const poll = async (): Promise<void> => {
      if (!live) return;
      if (await isPaid(analysisId)) {
        if (live) onPaid();
        return;
      }
      if (!live) return;
      if (Date.now() - started > POLL_GIVE_UP_MS) {
        setSlow(true);
        return;
      }
      setTimeout(() => void poll(), POLL_MS);
    };
    void poll();

    return () => {
      live = false;
    };
  }, [analysisId, onPaid]);

  const words = slow ? SLOW : WAITING;
  return (
    <div className="waiting" aria-live="polite">
      <p className="waiting-head">{words.head}</p>
      <p className="waiting-sub">{words.sub}</p>
    </div>
  );
}
