/**
 * The 13 categories, as a reader sees them.
 *
 * Verbatim from web/index.html. These are deliberately not the engine's
 * category ids: the engine says `rights_waiver`, a tenant reads "Protections
 * you'd be giving up". Keeping the two apart is what lets the rule table use
 * short stable keys without those keys ever reaching a page.
 */
import type { Flag } from "@inspectmylease/engine";

export const CATEGORY_LABEL: Record<string, string> = {
  deposit: "Your deposit",
  termination: "Leaving early, or being made to leave",
  renewal: "When the lease ends or renews",
  fees: "Fees and extra charges",
  rent: "Rent going up",
  maintenance: "Repairs, and who pays for them",
  liability: "What you're on the hook for",
  indemnity: "Who pays if someone sues",
  dispute: "If there's a disagreement",
  rights_waiver: "Protections you'd be giving up",
  entry: "The landlord coming into your home",
  use: "Guests, pets, and how you use the home",
  sublease_specific: "Renting from another tenant",
};

export const categoryLabel = (c: Flag["category"]): string => CATEGORY_LABEL[c] ?? "Other";
