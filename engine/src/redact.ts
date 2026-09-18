/**
 * redact.ts — mask anything in a report that could point at a person or a
 * door.
 *
 * Used to build the public sample report from a lease. It exists so that
 * pointing the sample generator at a real document is safe by default,
 * rather than safe only because the input happened to be a fixture.
 *
 * What stays: money, dates, durations, percentages. They are what make a
 * clause legible, and none of them names anybody. Masking them would not
 * protect a person, it would just make the sample useless.
 *
 * What goes: names introduced as parties, street addresses, unit numbers,
 * email addresses, phone numbers and postal codes.
 *
 * This is a masking pass over text, not an identity check. It is the second
 * line, behind the choice of input.
 */

type Replacement = string | ((match: string) => string);

const MASKS: ReadonlyArray<readonly [RegExp, Replacement]> = [
  [/[\w.+-]+@[\w-]+\.[\w.]{2,}/g, "[email removed]"],
  [/\b(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g, "[phone removed]"],
  [
    /\b\d{1,6}\s+(?:[A-Z][a-zA-Z]*\s+){1,3}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr|Lane|Ln|Court|Ct|Place|Pl|Way|Terrace|Circle|Cir)\b\.?/g,
    "[address removed]",
  ],
  // A unit designator, but only when what follows actually identifies a
  // door. "the unit habitable" is not an address, and masking it would
  // rewrite the finding rather than protect anyone.
  [/\b(?:Apartment|Apt|Unit|Suite|Ste)\.?\s*#?\s*(?=[\w-]*\d)[\w-]+/gi, "[unit removed]"],
  // A postal code means one that follows a state, not any five digits — a
  // dollar figure is five digits too, and it belongs in the report.
  [/\b[A-Z]{2}\s+\d{5}(?:-\d{4})?\b/g, "[postal code removed]"],
  // A party defined by name: `Landlord ("Oakview Properties LLC")`.
  [/\b(?:Landlord|Lessor|Owner|Tenant|Lessee|Resident|Sublessor|Sublessee)\s*\(\s*["“]?[^)"”]{1,80}["”]?\s*\)/g, (m: string) => `${m.split("(")[0]!.trimEnd()}`],
];

/** Masks one string. Returns it unchanged when there is nothing to mask. */
export function redactText(s: string): string {
  let out = s;
  for (const [re, to] of MASKS) out = typeof to === "function" ? out.replace(re, to) : out.replace(re, to);
  return out;
}

/**
 * Masks every string anywhere in a value, leaving numbers, booleans and the
 * shape of the object alone. Applied to the whole report rather than to the
 * quoted excerpts, because a headline can carry an address as easily as a
 * quote can.
 */
export function redactDeep<T>(value: T): T {
  if (typeof value === "string") return redactText(value) as unknown as T;
  if (Array.isArray(value)) return value.map(redactDeep) as unknown as T;
  if (value !== null && typeof value === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) o[k] = redactDeep(v);
    return o as T;
  }
  return value;
}
