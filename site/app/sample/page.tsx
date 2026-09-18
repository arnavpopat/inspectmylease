/**
 * /sample — a real report, produced by this tool from a sample lease and
 * then masked. It is not a picture of one.
 *
 * Rendered on the server from web/sample-report.json, the same file the old
 * page fetched. Nothing here is written by hand, which is the point: what a
 * prospective reader sees is what the product actually produces.
 */
import type { AnalysisResult } from "@inspectmylease/engine";
import { Report } from "../components/Report";
import { sampleReport } from "@/lib/statics";

export const dynamic = "force-dynamic";

function sample(): AnalysisResult | null {
  const raw = sampleReport();
  return raw === undefined ? null : (JSON.parse(raw) as AnalysisResult);
}

export default function SamplePage() {
  const analysis = sample();
  if (analysis === null) {
    return (
      <main>
        <p>The sample report hasn&apos;t been built yet.</p>
      </main>
    );
  }

  return (
    <main>
      <div className="sample-bar">
        <strong>This is a sample report.</strong>
        <p>
          A real report, produced by this tool from a sample lease and then masked. It is not a picture of one.{" "}
          <a href="/">Check your own lease</a>
        </p>
      </div>
      <Report analysis={analysis} />
    </main>
  );
}
