/**
 * exposure.ts — SCHEMA.md §3.1 `Exposure`, computed in code (§8 step 5).
 *
 * The spec defines the Exposure shape and the severity table it feeds but
 * not how each rule's dollar exposure is derived. This module is that
 * derivation, as data: one `ExposureModel` per rule.
 *
 *   - Rules with a `sev_override` are non-monetary (or uncapped) and carry
 *     no multiple; severity comes from the override (RULES.md §3 preamble).
 *   - Rules without an override get a monetary model. The multiple comes,
 *     in order, from: model-extracted values (§7.1 `extracted_values`),
 *     a multiplier readable in the clause text, then the model's default.
 *
 * Defaults are conservative round figures chosen so that a clause with no
 * stated number still scores; they are documented per rule below and are
 * the first thing to revisit once fixtures show real distributions.
 */

import { extractMultiplier } from "./pattern-pass/matchers";
import type { RuleDefinition } from "./rules";
import type { Exposure, LeaseContext } from "./types";

export type ExposureModel =
  | { kind: "non_monetary" }
  | { kind: "uncapped"; note: string }
  /** Multiple = deposit / rent when both known, else `default_multiple`. */
  | { kind: "deposit"; default_multiple: number }
  /** Multiple = term_months (default 12) × share. */
  | { kind: "remaining_term"; share: "full" | "roommate_share" }
  /** Multiple = extracted ?? text multiplier (if `from_text`) ?? default. */
  | { kind: "monthly_rent"; default_multiple: number; from_text?: true }
  | { kind: "fixed_fee"; default_multiple: number };

const UNCAPPED_NOTE = "unlimited — this obligation is not capped by the lease";

/** Explicit models. Any rule not listed and carrying a sev_override is non-monetary. */
export const EXPOSURE_MODELS: Readonly<Record<string, ExposureModel>> = {
  // Uncapped (all also carry sev_override 5; `is_uncapped` makes it explicit in output)
  IND_COVERS_LANDLORD_NEGLIGENCE: { kind: "uncapped", note: UNCAPPED_NOTE },
  // Demoted 2026-09-16: scored by sev_override (4), not forced to 5 via is_uncapped.
  IND_DEFEND_UNCAPPED: { kind: "non_monetary" },
  SUB_MASTER_LEASE_INDEMNITY: { kind: "uncapped", note: "unlimited — obligations under a lease you have not seen" },

  // Termination / renewal
  TERM_RELET_LIABILITY: { kind: "remaining_term", share: "full" },
  USE_GUEST_FEE: { kind: "non_monetary" },
  // Liability ends when the unit is re-rented, so the realistic exposure is
  // the vacancy gap, not the remaining term.
  TERM_RELET_MITIGATED: { kind: "monthly_rent", default_multiple: 2 },
  TERM_LIQUIDATED_EXCESSIVE: { kind: "fixed_fee", default_multiple: 3 },
  TERM_LIQUIDATED_STANDARD: { kind: "fixed_fee", default_multiple: 2 },
  TERM_HOLDOVER_PENALTY: { kind: "monthly_rent", default_multiple: 1.5, from_text: true },
  RENEW_AUTO_WITH_WINDOW: { kind: "remaining_term", share: "full" },
  RENEW_AUTO_NO_EXIT: { kind: "remaining_term", share: "full" },

  // Deposit
  DEP_NO_RETURN_DEADLINE: { kind: "deposit", default_multiple: 1 },
  DEP_NONREFUNDABLE_LABELED_DEPOSIT: { kind: "deposit", default_multiple: 1 },
  DEP_AUTO_DEDUCTION: { kind: "deposit", default_multiple: 1 },
  DEP_NO_ITEMIZATION: { kind: "deposit", default_multiple: 1 },
  DEP_NORMAL_WEAR_CHARGED: { kind: "deposit", default_multiple: 1 },
  SUB_DEPOSIT_HELD_BY_SUBLESSOR: { kind: "deposit", default_multiple: 1 },

  // Fees / rent — defaults approximate a year of the charge at typical rents
  FEE_LATE_DAILY_COMPOUND: { kind: "fixed_fee", default_multiple: 0.25 },
  FEE_JUNK_RECURRING: { kind: "fixed_fee", default_multiple: 0.25 },
  RENT_MIDTERM_INCREASE: { kind: "monthly_rent", default_multiple: 0.5 },

  // Liability / maintenance
  LIAB_JOINT_SEVERAL: { kind: "remaining_term", share: "roommate_share" },
  MAINT_SHIFT_MAJOR_SYSTEMS: { kind: "fixed_fee", default_multiple: 2 },
  MAINT_THRESHOLD_TENANT_PAYS: { kind: "fixed_fee", default_multiple: 0.5 },
};

export function exposureModelFor(rule: RuleDefinition): ExposureModel {
  const explicit = EXPOSURE_MODELS[rule.rule_id];
  if (explicit !== undefined) return explicit;
  if (rule.sev_override !== null) return { kind: "non_monetary" };
  throw new Error(`exposureModelFor: ${rule.rule_id} has no sev_override and no exposure model`);
}

/** Subset of RULES.md §7.1 `extracted_values` the exposure step reads. */
export interface ExtractedValues {
  multiple: number | null;
  amount_cents: number | null;
}

const DEFAULT_TERM_MONTHS = 12;

const fmt = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, "").replace(/\.$/, ""));

export function computeExposure(
  rule: RuleDefinition,
  context: LeaseContext,
  excerpt: string,
  extracted: ExtractedValues | null = null,
): Exposure {
  const model = exposureModelFor(rule);
  const rent = context.monthly_rent_cents;

  if (model.kind === "non_monetary") {
    return {
      basis: "non_monetary",
      multiple_of_rent: null,
      amount_cents: null,
      is_uncapped: false,
      worst_case_note: "affects what you can do rather than a fixed dollar amount",
    };
  }
  if (model.kind === "uncapped") {
    return { basis: "uncapped", multiple_of_rent: null, amount_cents: null, is_uncapped: true, worst_case_note: model.note };
  }

  let multiple: number;
  let note: string;
  switch (model.kind) {
    case "deposit": {
      const dep = context.deposit_cents;
      multiple = dep !== null && rent !== null && rent > 0 ? dep / rent : model.default_multiple;
      note = `your full deposit (${fmt(multiple)} month${multiple === 1 ? "" : "s"} of rent)`;
      break;
    }
    case "remaining_term": {
      const months = context.term_months ?? DEFAULT_TERM_MONTHS;
      const tc = context.tenant_count;
      const share = model.share === "full" ? 1 : tc !== null && tc > 1 ? (tc - 1) / tc : 0.5;
      multiple = months * share;
      note =
        model.share === "full"
          ? `rent for the remaining term (${months} months)`
          : `the other tenants' share of rent for the remaining term (${fmt(multiple)} months)`;
      break;
    }
    case "monthly_rent":
    case "fixed_fee": {
      const fromExtracted =
        extracted?.multiple ?? (extracted?.amount_cents != null && rent !== null && rent > 0 ? extracted.amount_cents / rent : null);
      const fromText = model.kind === "monthly_rent" && model.from_text === true ? extractMultiplier(excerpt) : null;
      multiple = fromExtracted ?? fromText ?? model.default_multiple;
      note = `about ${fmt(multiple)}× one month's rent`;
      break;
    }
  }

  multiple = Math.round(multiple * 10_000) / 10_000;
  return {
    basis: model.kind,
    multiple_of_rent: multiple,
    amount_cents: rent !== null ? Math.round(multiple * rent) : null,
    is_uncapped: false,
    worst_case_note: note,
  };
}
