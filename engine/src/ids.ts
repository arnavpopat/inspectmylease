/**
 * ids.ts — UUID v7 for `analysis_id` (SCHEMA.md §1). Time-ordered, so rows
 * sort by creation. Randomness and the clock are injectable for tests;
 * production uses the platform CSPRNG.
 */

export interface IdSource {
  now?: () => number;
  random?: (bytes: number) => Uint8Array;
}

const defaultRandom = (n: number): Uint8Array => globalThis.crypto.getRandomValues(new Uint8Array(n));

export function uuidv7(source: IdSource = {}): string {
  const ms = source.now?.() ?? Date.now();
  const rnd = (source.random ?? defaultRandom)(10);
  const b = new Uint8Array(16);
  // 48-bit big-endian millisecond timestamp
  b[0] = (ms / 2 ** 40) & 0xff;
  b[1] = (ms / 2 ** 32) & 0xff;
  b[2] = (ms / 2 ** 24) & 0xff;
  b[3] = (ms / 2 ** 16) & 0xff;
  b[4] = (ms / 2 ** 8) & 0xff;
  b[5] = ms & 0xff;
  b.set(rnd, 6);
  b[6] = (b[6]! & 0x0f) | 0x70; // version 7
  b[8] = (b[8]! & 0x3f) | 0x80; // variant 10
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
