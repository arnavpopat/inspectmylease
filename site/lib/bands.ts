/**
 * What each band says to a reader. Verbatim from web/index.html.
 *
 * The cutoffs are the engine's (scoring.ts); these are only the words, and
 * the page never decides a band of its own.
 */
import type { ScoreResult } from "@inspectmylease/engine";

type Band = ScoreResult["band"];

export const BAND_SENTENCE: Record<Band, string> = {
  standard: "This lease is close to normal.",
  negotiate: "A few things here are worth pushing back on.",
  significant: "This lease puts real risk on you.",
  lawyer: "Have this looked at before you go further.",
};

/** The four marks along the meter, and the chip on a saved report. */
export const BAND_SHORT: Record<Band, string> = {
  standard: "Ordinary",
  negotiate: "Push back",
  significant: "Real risk",
  lawyer: "Get advice",
};

export const BAND_ORDER: readonly Band[] = ["standard", "negotiate", "significant", "lawyer"];

/**
 * The short word for a band that arrives as a plain string.
 *
 * A stored summary carries `band: string`, because it was serialised from a
 * report that may predate the bands this build knows about. "Checked" is the
 * honest answer for one we cannot name, and it is what the old page said.
 */
export const bandShort = (band: string): string => (band in BAND_SHORT ? BAND_SHORT[band as Band] : "Checked");
