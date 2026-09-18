/**
 * lib/report.ts — how a report reads, in one place.
 *
 * Ported from the helpers in web/index.html. Two rules held to while moving
 * them: the wording is verbatim, and anything the engine already decides is
 * imported rather than restated.
 *
 * That second rule closes a real gap. The old page had its own copy of the
 * level mapping, and gate.ts says of its own: "The front end applies the
 * identical mapping to a full result; this is the one place it is written
 * down for a gated one." Two copies of a rule that must agree is a bug
 * waiting for someone to edit one of them, so this file imports `flagLevel`
 * and keeps only the labels.
 */

import { flagLevel, type Flag, type FlagLevel } from "@inspectmylease/engine";

export const LEVEL_LABEL: Record<FlagLevel, string> = {
  nuclear: "Serious: don't sign without advice",
  serious: "Serious",
  "worth-fixing": "Worth fixing",
  minor: "Minor",
};

/** Severity order, loudest first. */
export const LEVEL_ORDER: readonly FlagLevel[] = ["nuclear", "serious", "worth-fixing", "minor"];

export const LEVEL_NOUN: Record<FlagLevel, [string, string]> = {
  nuclear: ["dangerous problem", "dangerous problems"],
  serious: ["serious problem", "serious problems"],
  "worth-fixing": ["thing worth pushing back on", "things worth pushing back on"],
  minor: ["smaller thing", "smaller things"],
};

export const levelOf = (flag: Flag): { key: FlagLevel; label: string } => {
  const key = flagLevel(flag);
  return { key, label: LEVEL_LABEL[key] };
};

/** Nuclear first, then by score. */
export function sortFlags(flags: readonly Flag[]): Flag[] {
  return [...flags].sort((a, b) => (a.nuclear !== b.nuclear ? (a.nuclear ? -1 : 1) : b.scoring.normalized - a.scoring.normalized));
}

export interface FlagGroup {
  primary: Flag;
  others: Flag[];
}

/**
 * One card per kind of problem.
 *
 * A lease repeats the same clause across its addenda — a holdover penalty
 * can appear six times — and showing each one separately buries everything
 * else. The strongest instance leads; the rest sit behind "See the exact
 * wording" with their own text. This matches the score, which already counts
 * each rule once per lease.
 */
export function groupFlags(flags: readonly Flag[]): FlagGroup[] {
  const byRule = new Map<string, FlagGroup>();
  for (const f of sortFlags(flags)) {
    const seen = byRule.get(f.rule_id);
    if (seen) seen.others.push(f);
    else byRule.set(f.rule_id, { primary: f, others: [] });
  }
  return [...byRule.values()];
}

export const placesLabel = (n: number): string => (n === 1 ? "one other place" : `${n} other places`);
export const totalPlacesLabel = (n: number): string => `${n} places in the lease`;

export const countLine = (n: number): string =>
  n === 1 ? "We found one thing worth your attention." : `We found ${n} things worth your attention.`;

export const checksLine = (n: number): string =>
  n ? `We checked this lease against ${n} kinds of clause that commonly cost renters money.` : "";

/** A price as the reader's own locale writes it, with a plain fallback. */
export function money(cents: number, currency = "usd"): string {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: currency.toUpperCase() }).format(cents / 100);
  } catch {
    return `$${(cents / 100).toFixed(2)}`;
  }
}
