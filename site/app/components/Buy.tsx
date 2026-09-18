"use client";

/**
 * What it costs, and the ways to pay.
 *
 * Shown as soon as there is a locked report, before any account exists. The
 * order matters and was got wrong once: a reader who has just been given a
 * score will consider a price, but will not make an account for a number
 * they have not been told yet. So prices first, account only once they have
 * picked one, and the account is then a step inside buying rather than a
 * toll in front of it.
 *
 * Every price, name and blurb comes from `meta.plans`, which the server
 * builds from lib/pricing.ts. This component states no number of its own, so
 * changing a price changes it everywhere at once.
 */
import { useEffect, useState } from "react";
import { SignUpButton, useUser } from "@clerk/nextjs";
import type { ResponseMeta } from "@inspectmylease/api";
import { UNLOCK_BULLETS } from "../../../lib/pricing";
import { money } from "@/lib/report";
import { reportsLeftLine, startCheckout, useCredit } from "@/lib/checkout";
import { clerkEnabled } from "@/lib/clerk";

interface BuyProps {
  analysisId: string;
  meta: ResponseMeta;
  onUnlocked: () => void;
}

/** Shared by both variants below, so the panel reads the same either way. */
function usePurchase({ analysisId, onUnlocked }: Omit<BuyProps, "meta">) {
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  async function choose(plan: string) {
    setBusy(plan);
    setNote(null);
    const out = await startCheckout(analysisId, plan);
    if (out.kind === "redirect") {
      window.location.href = out.url;
      return;
    }
    if (out.kind === "already_paid") {
      onUnlocked();
      return;
    }
    setBusy(null);
    setNote(out.note);
  }

  async function spend() {
    setBusy("credit");
    setNote(null);
    const out = await useCredit(analysisId);
    if (out.unlocked) {
      onUnlocked();
      return;
    }
    setBusy(null);
    setNote(out.note ?? null);
  }

  return { busy, note, choose, spend, setBusy };
}

function Panel({
  meta,
  busy,
  note,
  onSpend,
  planButton,
}: {
  meta: ResponseMeta;
  busy: string | null;
  note: string | null;
  onSpend: () => void;
  planButton: (plan: ResponseMeta["plans"][number], i: number) => React.ReactNode;
}) {
  const left = meta.reports_left ?? 0;
  return (
    <section className="buy" aria-labelledby="buy-title">
      <h3 id="buy-title">Read the whole thing</h3>
      <ul id="buy-bullets">
        {UNLOCK_BULLETS.map((b) => (
          <li key={b}>{b}</li>
        ))}
      </ul>

      {/* Already bought more than one: spending one beats buying again. */}
      {left > 0 && (
        <div className="have">
          <p className="have-line">{reportsLeftLine(left)}</p>
          <button type="button" disabled={busy !== null} onClick={onSpend}>
            Use one on this lease
          </button>
        </div>
      )}

      <ul className="plans">
        {meta.plans.map((p, i) => (
          <li key={p.id} className={i === 0 ? "best" : ""}>
            <div className="plan-head">
              <span className="plan-name">{p.name}</span>
              <span className="plan-price">{money(p.price_cents, p.currency)}</span>
              {p.recurring && <span className="plan-per">a month</span>}
            </div>
            <p className="plan-blurb">{p.blurb}</p>
            {planButton(p, i)}
          </li>
        ))}
      </ul>

      <p className="sample-line">
        <a href="/sample">Look at a sample report first</a>
      </p>
      {note && (
        <p className="checkout-note" aria-live="polite">
          {note}
        </p>
      )}
    </section>
  );
}

/**
 * With Clerk on: picking a plan while signed out opens sign-up, and the
 * purchase resumes by itself once the account exists.
 *
 * Resuming matters more than it sounds. Making someone find the price again
 * after signing up is how the earlier version lost people — and worse, lost
 * their report with it.
 *
 * Opening the modal is `<SignUpButton>`'s job — it is the path Clerk
 * supports and the one that demonstrably works. The catch is that it clones
 * its child and injects its own `onClick`, so a handler put there to record
 * which plan was picked silently replaces Clerk's and the button does
 * nothing. `onClickCapture` on a wrapper runs first, on the way down, and
 * leaves Clerk's handler intact — and unlike `onMouseDown` it still fires
 * for someone using a keyboard.
 *
 * (`useClerk().openSignUp()` looks like the tidier answer and does nothing
 * at all here — no modal, no error. Not worth trying again.)
 */
function BuyAuthed(props: BuyProps) {
  const { busy, note, choose, spend } = usePurchase(props);
  const { isSignedIn, isLoaded } = useUser();
  const [pending, setPending] = useState<string | null>(null);

  useEffect(() => {
    if (isLoaded && isSignedIn && pending !== null) {
      const plan = pending;
      setPending(null);
      void choose(plan);
    }
    // `choose` is stable enough for this: it only closes over the analysis id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoaded, isSignedIn, pending]);

  return (
    <Panel
      meta={props.meta}
      busy={busy}
      note={note}
      onSpend={spend}
      planButton={(p, i) => {
        const label = p.recurring ? "Subscribe" : "Choose this";
        const className = i === 0 ? "" : "secondary";
        if (isSignedIn) {
          return (
            <button type="button" className={className} disabled={busy !== null} onClick={() => void choose(p.id)}>
              {label}
            </button>
          );
        }
        return (
          // Remember the plan on the way down, then let Clerk open the modal.
          // The effect above finishes the purchase once the account exists.
          <span onClickCapture={() => setPending(p.id)}>
            <SignUpButton mode="modal">
              <button type="button" className={className} disabled={busy !== null}>
                {label}
              </button>
            </SignUpButton>
          </span>
        );
      }}
    />
  );
}

/** Without Clerk configured there is no account step to insert. */
function BuyOpen(props: BuyProps) {
  const { busy, note, choose, spend } = usePurchase(props);
  return (
    <Panel
      meta={props.meta}
      busy={busy}
      note={note}
      onSpend={spend}
      planButton={(p, i) => (
        <button type="button" className={i === 0 ? "" : "secondary"} disabled={busy !== null} onClick={() => void choose(p.id)}>
          {p.recurring ? "Subscribe" : "Choose this"}
        </button>
      )}
    />
  );
}

export function Buy(props: BuyProps) {
  // Hooks cannot be conditional, and `useUser` needs a provider — so the
  // branch is at the component boundary rather than inside one.
  return clerkEnabled() ? <BuyAuthed {...props} /> : <BuyOpen {...props} />;
}
