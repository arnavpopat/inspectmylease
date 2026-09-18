/**
 * /privacy — what we store, in plain terms.
 *
 * Verbatim from web/index.html. Not reworded, because this page is the one
 * the trust note on the upload screen points at, and rewording a retention
 * claim to sound better is how a claim stops being true.
 *
 * Two things here describe behaviour rather than intent, so they must be
 * changed only when the behaviour changes: reports are readable by anyone
 * with the link (the v2 plan narrows this, and it has not shipped), and
 * passwords are stored here as a hash (Supabase Auth will take that over).
 */
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "What we store — Inspect My Lease",
  description: "What happens to your lease, your report and your account, in plain terms.",
};

export default function PrivacyPage() {
  return (
    <main>
      <section id="privacy" aria-labelledby="privacy-title">
        <h2 id="privacy-title">What we store</h2>
        <p className="privacy-lead">In plain terms, so you can decide before you upload anything.</p>

        <h3>The file you upload</h3>
        <p>
          We don&apos;t keep it. It is held in memory while we read the text out of it, then discarded. It is never written to disk and never goes into
          our database. If you paste the text instead, the same is true of what you pasted.
        </p>

        <h3>Your report</h3>
        <p>
          We keep this, for as long as the service exists, so you can come back to it. It contains the score, the clauses we flagged, and a short quote
          from your lease for each one, at most 400 characters. Those quotes are the report: without them we would be telling you something is wrong
          without showing you where. It also contains the two optional answers you gave us, the rent and whether you have signed.
        </p>

        <h3>Who can read your report</h3>
        <p>
          Anyone with its link. There is no password on it, which is what makes it work with no account. We ask search engines not to index those pages,
          and they are not listed anywhere on this site. Treat the link like the report itself.
        </p>

        <h3>Your account, if you make one</h3>
        <p>
          Your email address, your password stored as a hash we cannot reverse, and the list of which reports are yours. Nothing else. There is no
          profile, and we never ask for your name, address or phone number.
        </p>

        <h3>Payments</h3>
        <p>
          Stripe handles these. Your card details go to them and never touch our servers. We keep the Stripe reference, the amount and the date, which is
          what lets us know your report is paid for.
        </p>

        <h3>Cookies</h3>
        <p>
          One, and only once you sign in, so we know it is you. There is no advertising or analytics on this site and nothing follows you to other sites.
        </p>

        <h3>Getting your data removed</h3>
        <p>Email us and we will delete your account and your reports. There is no button for this yet, which we would rather tell you than hide.</p>

        <p className="privacy-note">This page describes what the software does. It is not a legal privacy policy, and it is not legal advice.</p>

        <div className="actions">
          <a className="button" href="/">
            Check a lease
          </a>
        </div>
      </section>
    </main>
  );
}
