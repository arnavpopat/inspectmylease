/**
 * lib/limits.ts — how big an upload this deployment can actually accept.
 *
 * The engine allows 25 MB. A serverless function on Vercel does not: request
 * bodies are capped around 4.5 MB, and a bigger one is rejected by the
 * platform before any of our code runs. The reader gets a bare
 * "Request Entity Too Large" page instead of the careful message we wrote,
 * and scanned leases are routinely over that.
 *
 * So the ceiling is checked in the browser, where we can say something
 * useful, and say it before they wait for an upload that cannot succeed.
 *
 * Pasting the text has no such limit, which is what the message offers.
 */

/** Vercel's documented cap, with a little room for the multipart envelope. */
export const UPLOAD_MAX_BYTES = 4 * 1024 * 1024;

export const tooBig = (file: File): boolean => file.size > UPLOAD_MAX_BYTES;

export function tooBigMessage(file: File): string {
  const mb = (file.size / 1024 / 1024).toFixed(1);
  return `That file is ${mb} MB, and we can only accept uploads up to ${UPLOAD_MAX_BYTES / 1024 / 1024} MB. Paste the text of the lease instead — there is no size limit on that.`;
}
