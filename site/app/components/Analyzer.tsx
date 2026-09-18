"use client";

/**
 * Upload, then progress, then the report.
 *
 * Holds which screen is showing while the engine runs. The landing content —
 * headline, hero — is passed in as `children` and rendered only while nothing
 * has been uploaded, so a server component can build the hero from a real
 * report while this stays a client component that owns the state.
 *
 * The finished report is NOT held here. It goes to its own URL, and this
 * page navigates there. Keeping it in state cost a reader their report once:
 * signing up navigated away, the state went with it, and they landed back on
 * an empty upload form having already been told their score. Every report has
 * a permanent link — using it is what makes the report survive anything that
 * moves the page.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ApiError } from "@inspectmylease/api";
import { analyze, type ProgressStep } from "@/lib/analyze";
import { Progress } from "./Progress";
import { Upload, type UploadSubmission } from "./Upload";

type Screen =
  | { at: "upload" }
  | { at: "progress"; step: ProgressStep }
  | { at: "error"; error: Partial<ApiError["error"]> | null };

export function Analyzer({ children }: { children: React.ReactNode }) {
  const [screen, setScreen] = useState<Screen>({ at: "upload" });
  const router = useRouter();

  async function start(submission: UploadSubmission) {
    const body = new FormData();
    if (submission.file) body.set("file", submission.file);
    else body.set("text", submission.text);
    body.set("context", JSON.stringify(submission.context));

    setScreen({ at: "progress", step: "extracting" });
    await analyze(body, {
      onProgress: (step) => setScreen({ at: "progress", step }),
      // Straight to the report's own link. The progress screen stays up
      // until the navigation lands, so there is no blank frame in between.
      onResult: (envelope) => router.push(envelope.meta.result_url),
      onError: (error) => setScreen({ at: "error", error }),
    });
  }

  if (screen.at === "progress") return <Progress step={screen.step} />;

  if (screen.at === "error") {
    return (
      <section className="error-box">
        <h2>{screen.error?.message ?? "Something went wrong while analyzing this lease."}</h2>
        {screen.error?.hint && <p>{screen.error.hint}</p>}
        <p className="center">
          <button type="button" onClick={() => setScreen({ at: "upload" })}>
            Try again
          </button>
        </p>
      </section>
    );
  }

  return (
    <>
      {children}
      <Upload onSubmit={start} />
    </>
  );
}
