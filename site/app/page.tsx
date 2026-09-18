/**
 * The landing page.
 *
 * A server component, so the hero can be built from a real report on disk.
 * The interactive part lives in <Analyzer>, which takes this content as
 * children and drops it the moment a lease is uploaded — at that point the
 * reader has stopped being sold to and started waiting.
 *
 * Headline and subheadline are draft #3 and #1 from COPY.md, chosen because
 * three concrete clauses do work that an abstract promise cannot. They are
 * meant to be replaced once you have picked; everything else here works
 * whatever the words say.
 */
import { Analyzer } from "./components/Analyzer";
import { Hero } from "./components/Hero";

export default function Home() {
  return (
    <main className="landing">
      <Analyzer>
        <header className="pitch">
          <h1>Your lease has things in it you&apos;d never agree to out loud.</h1>
          <p className="lead">
            Automatic renewals, fees that compound daily, clauses that make you pay your landlord&apos;s lawyer. Upload your lease and we&apos;ll show
            you every one that could cost you money — in plain English, in under a minute.
          </p>
        </header>

        <Hero />
      </Analyzer>
    </main>
  );
}
