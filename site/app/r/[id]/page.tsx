/**
 * /r/{id} — a report at its own link.
 *
 * Server-rendered from the API, so the page arrives with its content rather
 * than fetching it after paint. The gate has already run by then: a report
 * that has not been paid for simply arrives without its findings.
 *
 * `?paid=1` is where Stripe sends the reader back. The redirect grants
 * nothing — the webhook does — so that flag only tells the page to wait.
 */
import { notFound } from "next/navigation";
import type { AnalyzeEnvelope } from "@inspectmylease/api";
import { app } from "@/lib/app";
import { ReportScreen } from "@/app/components/ReportScreen";

export const dynamic = "force-dynamic";

export default async function ReportPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const query = await searchParams;

  // Straight to the app rather than over HTTP to ourselves: same code, same
  // gate, one less hop, and it works before the site has a public URL.
  const { app: a } = await app();
  const res = await a.fetch(new Request(`http://internal/api/analyze/${encodeURIComponent(id)}`), {});
  if (!res.ok) notFound();
  const envelope = (await res.json()) as AnalyzeEnvelope;

  return <ReportScreen envelope={envelope} returningFromStripe={query["paid"] === "1"} />;
}
