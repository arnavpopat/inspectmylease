"use client";

/**
 * Step 1 of 2: the lease, and two questions about it.
 *
 * Ported from web/index.html, wording unchanged. Two behaviours from the old
 * page are deliberate and easy to lose in a rewrite:
 *
 *  - Choosing a file sends nothing. It waits until the button under the
 *    questions is pressed, so the questions are still worth answering after
 *    the file is chosen.
 *  - The button sits after the questions, so answering them comes before
 *    pressing it rather than after.
 */
import { useRef, useState } from "react";
import type { LeaseContext } from "@inspectmylease/engine";
import { tooBig, tooBigMessage } from "@/lib/limits";

export interface UploadSubmission {
  file: File | null;
  text: string;
  context: Pick<LeaseContext, "monthly_rent_cents" | "already_signed" | "lease_type">;
}

export function Upload({ onSubmit }: { onSubmit: (s: UploadSubmission) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [pasting, setPasting] = useState(false);
  const [text, setText] = useState("");
  const [rent, setRent] = useState("");
  const [signed, setSigned] = useState(false);
  const [sublease, setSublease] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  /**
   * Checked here rather than on the server, because the server never sees
   * it: a body over the platform's limit is rejected before our code runs,
   * and the reader gets a bare error page. Better to say so instantly than
   * after they have waited for an upload that cannot succeed.
   */
  function accept(picked: File | null): void {
    if (picked !== null && tooBig(picked)) {
      setRefused(tooBigMessage(picked));
      setFile(null);
      if (input.current) input.current.value = "";
      return;
    }
    setRefused(null);
    setFile(picked);
  }

  /** Digits only: people type "$1,800" and mean 1800. */
  function context(): UploadSubmission["context"] {
    const digits = rent.replace(/[^0-9]/g, "");
    return {
      monthly_rent_cents: digits ? Number(digits) * 100 : null,
      already_signed: signed,
      lease_type: sublease ? "sublease" : "unknown",
    };
  }

  const submit = () => onSubmit({ file, text, context: context() });
  const ready = file !== null || text.trim().length > 0;

  return (
    <section id="upload" className="panel" aria-labelledby="upload-title">
      <p className="step-label" id="upload-title">
        Step 1 of 2 · Your lease
      </p>

      <label
        className={`drop${dragging ? " over" : ""}`}
        htmlFor="file"
        tabIndex={0}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const dropped = e.dataTransfer.files[0];
          if (dropped) accept(dropped);
        }}
      >
        <p className="big">Drop your lease here</p>
        <p className="sub">PDF, Word, or paste the text.</p>
        <span className="button fake-button">Choose a file from your computer</span>
      </label>
      <input
        ref={input}
        type="file"
        id="file"
        hidden
        accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        onChange={(e) => accept(e.target.files?.[0] ?? null)}
      />

      {refused && (
        <p className="chosen refused" aria-live="polite">
          {refused}{" "}
          <button type="button" className="linky" onClick={() => { setRefused(null); setPasting(true); }}>
            Paste the text instead
          </button>
        </p>
      )}

      {file && (
        <p className="chosen" aria-live="polite">
          <span>{file.name}</span>{" "}
          <button
            type="button"
            className="linky"
            onClick={() => {
              setFile(null);
              if (input.current) input.current.value = "";
            }}
          >
            Choose a different file
          </button>
        </p>
      )}

      <p className="or">— or —</p>
      <p className="center">
        <button type="button" className="secondary" onClick={() => setPasting((p) => !p)}>
          Paste the text of the lease instead
        </button>
      </p>
      {pasting && (
        <div id="paste">
          <label htmlFor="paste-text" className="kicker">
            Paste the whole lease below.
          </label>
          <textarea id="paste-text" placeholder="Paste your lease here" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
      )}

      <fieldset className="context">
        <legend>Two quick questions (optional, but they make the answer better)</legend>
        <label>
          Monthly rent, in dollars <input type="text" inputMode="numeric" placeholder="for example 1800" value={rent} onChange={(e) => setRent(e.target.value)} />
        </label>
        <label>
          <input type="checkbox" checked={signed} onChange={(e) => setSigned(e.target.checked)} /> I have already signed this lease
        </label>
        <label>
          <input type="checkbox" checked={sublease} onChange={(e) => setSublease(e.target.checked)} /> I am renting from another tenant, not the owner (a sublease)
        </label>
      </fieldset>

      {ready && (
        <p className="center submit-row">
          <button type="button" onClick={submit}>
            Check this lease
          </button>
        </p>
      )}

      <p className="price-note">
        <strong>Checking your lease is free.</strong> If we find nothing serious, the whole report is free too.
      </p>

      <p className="trust">
        <span>
          <strong>We don&apos;t keep the file you upload.</strong> We read it, then discard it. Your report is saved so you can come back to it, and it quotes the
          clauses we flagged. <a href="/privacy">What we store</a>
        </span>
      </p>
    </section>
  );
}
