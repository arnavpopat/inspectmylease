/**
 * lease-kind.ts — a light heuristic that notices when a document reads
 * like a commercial lease rather than a home rental.
 *
 * The engine's norms are residential (RULES.md §5, §9). A commercial lease
 * scored against them produces a meaningless number and, worse, prose that
 * calls ordinary business terms red flags. This does not refuse the
 * document; it produces a warning the results page shows above the meter.
 *
 * Pure vocabulary counting over the whole text. Signals are phrases that
 * essentially never appear in a residential lease (rentable square feet,
 * base rent, percentage rent) and phrases that essentially never appear in
 * a commercial one (apartment, roommate, pets). Copy follows SCHEMA.md §9:
 * it says what the document looks like, not what the law does.
 */

export type LeaseKind = "residential" | "commercial" | "unclear";

export interface LeaseKindResult {
  kind: LeaseKind;
  /** Distinct commercial phrases found, in the order listed below. */
  commercial_signals: string[];
  /** Distinct residential phrases found. */
  residential_signals: string[];
}

const COMMERCIAL: readonly [label: string, re: RegExp][] = [
  ["retail space", /\bretail\s+(space|premises|use|tenant)\b/i],
  ["office space", /\boffice\s+(space|premises|building|use)\b/i],
  ["warehouse or industrial space", /\b(warehouse|industrial)\s+(space|premises|use|building)\b/i],
  ["rentable square feet", /\b(rentable|usable|leasable)\s+(square\s+feet|square\s+footage|area)\b/i],
  ["square footage", /\bsquare\s+(feet|footage)\b/i],
  ["base rent", /\bbase\s+rent\b/i],
  ["additional rent", /\badditional\s+rent\b/i],
  ["percentage rent", /\bpercentage\s+rent\b/i],
  ["common area maintenance charges", /\b(common\s+area\s+maintenance|cam\s+charges?)\b/i],
  ["operating expenses", /\boperating\s+expenses\b/i],
  ["tenant improvements", /\btenant\s+improvements?\b/i],
  ["a permitted use clause", /\bpermitted\s+use\b/i],
  ["business insurance", /\b(business\s+automobile|commercial\s+general\s+liability|workers'?\s+compensation)\b/i],
  ["a business tenant", /\btenant'?s\s+(business|employees|customers|contractors)\b/i],
];

const RESIDENTIAL: readonly [label: string, re: RegExp][] = [
  ["apartment", /\bapartment\b/i],
  ["residence or dwelling", /\b(residence|dwelling|dwelling\s+unit)\b/i],
  ["residential", /\bresidential\b/i],
  ["roommate", /\broommates?\b/i],
  ["bedroom", /\bbedrooms?\b/i],
  ["pets", /\bpets?\b/i],
  ["occupants", /\boccupants?\b/i],
  ["renter's insurance", /\brenter'?s'?\s+insurance\b/i],
  ["guests", /\bguests?\b/i],
  ["household", /\bhousehold\b/i],
];

export function detectLeaseKind(text: string): LeaseKindResult {
  const commercial_signals = COMMERCIAL.filter(([, re]) => re.test(text)).map(([label]) => label);
  const residential_signals = RESIDENTIAL.filter(([, re]) => re.test(text)).map(([label]) => label);
  const c = commercial_signals.length;
  const r = residential_signals.length;
  let kind: LeaseKind = "residential";
  if (c >= 3 && c >= 2 * r) kind = "commercial";
  else if (c >= 3 && c > r) kind = "unclear";
  return { kind, commercial_signals, residential_signals };
}

/** The warning shown above the meter, or null for a home rental. */
export function leaseKindWarning(result: LeaseKindResult): string | null {
  if (result.kind === "residential") return null;
  const examples = result.commercial_signals.slice(0, 3);
  const list = examples.length === 1 ? examples[0]! : examples.length === 2 ? `${examples[0]} and ${examples[1]}` : `${examples[0]}, ${examples[1]}, and ${examples[2]}`;
  if (result.kind === "commercial") {
    return `This looks like a commercial lease: it mentions ${list}. This tool describes what is normal in home rentals, so the risk levels and explanations below may not fit a business lease. If you are renting a home, you can ignore this note.`;
  }
  return `Parts of this document read like a commercial lease (it mentions ${list}). The risk levels below assume a home rental, so treat them with some caution.`;
}
