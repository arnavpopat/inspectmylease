# RULES.md — detection rules, patterns, and deviation notes

Companion to `SCHEMA.md`. This file defines everything `SCHEMA.md` references but does not specify: the pattern primitives, the rule table (`rule_id` → tier, likelihood, nuclear, redline), the deviation notes, the missing-clause checklist, and the LLM classification contract.

**No state-law layer by design.** This engine makes no assertions about legality or enforceability, so nothing here requires attorney review or per-state maintenance. Risk is framed as deviation from ordinary market practice, which is an observation about contracts rather than a claim about the law. If you ever add state-law claims back, they need verification and upkeep by someone qualified — see `SCHEMA.md` §9.

---

## 1. The pattern pass

### 1.1 Normalization

Before matching, normalize the extracted text while preserving a char-offset map back to the original (you need the original offsets for `flag.span`):

1. Unicode NFKC.
2. Collapse all whitespace runs to a single space; strip soft hyphens and line-break hyphenation (`inden-\ntify` → `indemnify`).
3. Lowercase for matching only. Keep the original casing for `excerpt`.
4. Normalize smart quotes and dashes to ASCII.
5. Strip page headers/footers that repeat on >60% of pages (they create false spans).

Do **not** strip section numbers — they help with clause boundary detection.

### 1.2 Matching

Each rule fires when its boolean expression over pattern primitives evaluates true **within a single clause window**. A clause window is the span between clause boundaries, capped at 1,200 characters.

Clause boundary heuristics, in priority order:
1. Numbered or lettered section headings (`12.`, `12.3`, `(a)`, `ARTICLE VII`)
2. Double newline in the pre-normalized text
3. Sentence boundary, if neither of the above lands within 1,200 chars

### 1.3 Span expansion

Expand a match to full clause bounds, then trim to 400 chars for `excerpt` by keeping the matched sentence plus as much leading context as fits. Ellipsize with `…` at sentence boundaries only, never mid-word.

### 1.4 Deduplication

Two candidates with the same `rule_id` and overlapping spans collapse to one, keeping the wider span. Two candidates with different `rule_id`s and identical spans both survive — one clause can carry several distinct risks, and they score separately.

### 1.5 Precedence

Some rules subsume others. When both fire on the same span, keep only the higher-precedence rule:

| Winner | Suppresses |
|---|---|
| `IND_COVERS_LANDLORD_NEGLIGENCE` | `IND_BROAD_SCOPE`, `IND_ONE_WAY`, `IND_DEFEND_UNCAPPED` |
| `TERM_ACCELERATION` (implemented as `NUC_RENT_ACCELERATION`) | `TERM_RELET_LIABILITY`, `TERM_RELET_MITIGATED` |
| `WAIVE_HABITABILITY` | `MAINT_AS_IS` |
| `USE_ARREST_TERMINATION` | `NUC_CRIME_FREE` |
| `DEP_NONREFUNDABLE_LABELED_DEPOSIT` | `DEP_AUTO_DEDUCTION` |

---

## 2. Pattern primitives

Case-insensitive, applied to normalized text. `\b` word boundaries assumed. These are deliberately over-inclusive — the LLM classification step in §7 is what rejects false positives.

| id | pattern (regex) |
|---|---|
| `P_HOLD_HARMLESS` | `hold\s+(the\s+)?(landlord\|lessor\|owner\|sublessor)[^.]{0,80}harmless` |
| `P_INDEMNIFY` | `\bindemnif(y\|ies\|ication)\b` |
| `P_DEFEND_DUTY` | `\bdefend\b[^.]{0,60}\b(landlord\|lessor\|owner)\b` |
| `P_ANY_AND_ALL_CLAIMS` | `any\s+and\s+all\s+(claims\|liabilit\|damages\|losses)` |
| `P_REGARDLESS_OF_CAUSE` | `regardless\s+of\s+(the\s+)?(cause\|fault\|negligence)\|whether\s+or\s+not\s+caused\s+by` |
| `P_LANDLORD_NEGLIGENCE` | `(negligence\|willful\s+misconduct\|act\s+or\s+omission)[^.]{0,40}(of\|by)\s+(landlord\|lessor\|owner)` |
| `P_ADDITIONAL_INSURED` | `additional\s+insured` |
| `P_SUBROGATION` | `waiv\w+[^.]{0,40}subrogation` |
| `P_CONFESS_JUDGMENT` | `confess\w*\s+judgment\|cognovit\|warrant\s+of\s+attorney` |
| `P_ACCELERATE` | `acceler\w+\|entire\s+(remaining\s+)?(balance\|rent\|term)[^.]{0,40}(due\|payable)\s+immediately` |
| `P_SELF_HELP` | `(change\|re-?key\|replace)\s+the\s+locks\|enter\s+and\s+take\s+possession\|remove\s+(tenant'?s?\s+)?(property\|belongings)[^.]{0,60}without` |
| `P_WAIVE_NOTICE` | `waiv\w+[^.]{0,60}(notice\|demand\|right\s+to\s+cure)` |
| `P_WAIVE_HABITABILITY` | `waiv\w+[^.]{0,60}(habitab\|implied\s+warrant)` |
| `P_AS_IS` | `\bas[-\s]is\b\|in\s+its\s+present\s+condition` |
| `P_LIEN` | `\blien\b[^.]{0,60}(personal\s+property\|belongings\|goods)` |
| `P_UNILATERAL_MOD` | `(landlord\|lessor\|owner)\s+may[^.]{0,60}(modify\|amend\|change\|alter)[^.]{0,40}(rules\|terms\|lease\|fees)` |
| `P_SOLE_DISCRETION` | `sole\s+(and\s+absolute\s+)?discretion` |
| `P_AUTO_RENEW` | `automatically\s+(renew\|extend\|continue)\|shall\s+renew\s+for` |
| `P_NOTICE_WINDOW` | `(\d{1,3})\s*(\(\w+\)\s*)?days?[^.]{0,60}(written\s+)?notice` |
| `P_MONTH_TO_MONTH` | `month[-\s]to[-\s]month` |
| `P_RELET` | `re-?let\|re-?rent\|until\s+a\s+(new\s+)?tenant` |
| `P_LIQUIDATED` | `liquidated\s+damages\|termination\s+fee\|early\s+(termination\|cancellation)\s+(fee\|charge)` |
| `P_HOLDOVER` | `holdover\|hold\s+over\|remain\w*\s+in\s+possession\s+after` |
| `P_JOINT_SEVERAL` | `joint\w*\s+and\s+several\w*` |
| `P_GUARANTY` | `guarant(y\|or\|ee)\b` |
| `P_DEPOSIT` | `security\s+deposit\|damage\s+deposit` |
| `P_NONREFUNDABLE` | `non-?refundable` |
| `P_AUTO_DEDUCT` | `(carpet\s+clean\|repaint\|painting\|cleaning\s+fee)[^.]{0,80}(deduct\|withheld\|charged)\|shall\s+be\s+deducted` |
| `P_LATE_FEE` | `late\s+(fee\|charge\|payment\s+penalty)` |
| `P_DAILY_FEE` | `per\s+day\|each\s+day\|daily\s+(fee\|charge)` |
| `P_RUBS` | `ratio\s+utility\|rubs\b\|allocat\w+[^.]{0,40}utilit` |
| `P_JUNK_FEE` | `(admin\w*\|amenity\|technology\|valet\s+trash\|pest\s+control\|package)\s+fee` |
| `P_ARBITRATION` | `arbitrat\w+` |
| `P_CLASS_WAIVER` | `class\s+(action\|arbitration)[^.]{0,40}waiv\|waiv\w+[^.]{0,40}class\s+action` |
| `P_JURY_WAIVER` | `waiv\w+[^.]{0,60}(trial\s+by\s+jury\|jury\s+trial)` |
| `P_ATTORNEY_FEES` | `attorney\w*'?s?\s+fees` |
| `P_PREVAILING_PARTY` | `prevailing\s+party` |
| `P_VENUE` | `(venue\|jurisdiction\|forum)[^.]{0,60}(shall\s+be\|exclusive)` |
| `P_ENTRY` | `(enter\|entry\|access)[^.]{0,80}(premises\|unit\|apartment)` |
| `P_NO_NOTICE_ENTRY` | `without\s+(prior\s+)?notice\|at\s+any\s+time` |
| `P_REPAIR_TENANT` | `tenant\s+(shall\s+be\s+)?(responsible\s+for\|shall\s+(maintain\|repair))` |
| `P_HVAC_APPLIANCE` | `hvac\|air\s+condition\|furnace\|water\s+heater\|appliance\|plumbing` |
| `P_REPAIR_THRESHOLD` | `repairs?\s+(under\|up\s+to\|not\s+exceeding\|less\s+than)\s*\$?\s*\d` |
| `P_CRIME_FREE` | `crime[-\s]free\|one[-\s]strike\|drug[-\s]free\s+(housing\|addendum)` |
| `P_ARREST` | `\barrest\w*\b\|police\s+(contact\|activity\|report)` |
| `P_NUISANCE` | `\bnuisance\b\|disturb\w+[^.]{0,40}(other\s+tenants\|neighbors)` |
| `P_GUEST_LIMIT` | `guest\w*[^.]{0,80}(<number or number-word>\s*(\w+\s+){0,2}(days?\|nights?)\|(shall\|may\|must)\s+not[^.]{0,40}(exceed\|remain\|stay))` — widened 2026-09-16: number words ("seven consecutive days") and a word between the number and the unit ("14 total nights") both appear in real leases |
| `P_GUEST_FEE` | `\bguests?\b[^.]{0,60}\b(fee\|charge\|surcharge)\b\|\b(fee\|charge\|surcharge)\b[^.]{0,60}\bguests?\b` |
| `P_SUBLET_BAN` | `(shall\s+not\|may\s+not\|prohibited\s+from)[^.]{0,40}(sublet\|sublease\|assign)` |
| `P_MASTER_LEASE` | `master\s+lease\|prime\s+lease\|overlease\|original\s+lease` |
| `P_SUBLESSOR_INDEMNITY` | `indemnif\w+[^.]{0,80}(sublessor\|sublandlord\|original\s+tenant\|prime\s+tenant)` |
| `P_ESCALATION` | `(rent\s+shall\s+)?increase[^.]{0,60}(\d+\s*%\|annually\|each\s+year)` |
| `P_ALTERATION_RESTORE` | `restore[^.]{0,60}original\s+condition\|remove\s+all\s+(alterations\|fixtures)` |
| `P_ESTOPPEL` | `estoppel\s+certificate` |
| `P_SUBORDINATION` | `subordinat\w+[^.]{0,60}(mortgage\|deed\s+of\s+trust\|lender)` |

---

## 3. Rule table

Columns map directly onto `SCHEMA.md` §3. `sev_override` applies only to non-monetary clauses where `SCHEMA.md` §5.1's dollar mapping doesn't work; blank means severity is computed from `exposure.multiple_of_rent`.

`asym` is the default asymmetry; the LLM classification can raise it to 1.5 when it reports the obligation is one-way and uncapped.

### 3.0 The `teaser` field

Every rule carries one more authored field that the tables below do not have a
column for, because it is a sentence rather than a value: `teaser`.

It is one sentence saying what kind of problem the rule describes, and
nothing about anybody's particular clause.

**Nothing renders it today.** The anonymous view shows the score and how many
findings sit at each severity, and no finding at all — not a headline, not a
category, not a teaser. The field is kept because it is the one sentence that
can safely describe a rule to someone who has not paid, and the rules below
keep it fit for that the day something shows it again.

Rules it must hold to:

- **Authored once, per rule, by hand.** It lives beside the rule in
  `engine/src/rules/index.ts` and changes only when someone edits it there.
- **It is not a shortened `plain_english`.** It is a separate field. Nothing
  truncates, summarizes or paraphrases prose at runtime to produce one —
  `engine/src/gate.ts` reads the authored string and nothing else, and a test
  asserts the gate contains no slicing and no reference to the prose fields.
- **Byte-identical across analyses.** Two leases that fire the same rule show
  the same teaser, character for character, however differently the two
  clauses are worded.
- **Deliberately generic.** No number, no quotation, nothing drawn from the
  document. A teaser that reveals a figure from the lease is a leak.
- **One plain sentence**, ending in a period, between 30 and 120 characters.
- **It passes the §7 leak guard**, like every other piece of static copy, so a
  teaser never states a legal conclusion.

The tests for all of this are in `engine/src/gate.test.ts`.

### 3.1 Indemnity

| rule_id | expr | tier | nuclear | lik | sev_override | asym |
|---|---|---|---|---|---|---|
| `IND_COVERS_LANDLORD_NEGLIGENCE` | (`P_INDEMNIFY` ∨ `P_HOLD_HARMLESS`) ∧ (`P_REGARDLESS_OF_CAUSE` ∨ `P_LANDLORD_NEGLIGENCE`) | 2 | ✅ | 0.4 | 5 | 1.5 |
| `IND_DEFEND_UNCAPPED` | `P_DEFEND_DUTY` ∧ ¬(cap language in window) | 2 | — | 0.4 | 4 | 1.5 |
| `IND_BROAD_SCOPE` | (`P_INDEMNIFY` ∨ `P_HOLD_HARMLESS`) ∧ `P_ANY_AND_ALL_CLAIMS` | 2 | — | 0.4 | 4 | 1.25 |
| `IND_ONE_WAY` | `P_INDEMNIFY` ∧ no reciprocal indemnity anywhere in document | 2 | — | 0.4 | 3 | 1.5 |
| `IND_SURVIVES_INDEFINITELY` | `P_INDEMNIFY` ∧ `surviv\w+` ∧ no time limit in window | 2 | — | 0.3 | 3 | 1.5 |
| `IND_COMMON_AREAS` | (`P_INDEMNIFY` ∨ `P_HOLD_HARMLESS`) ∧ `common\s+area\|stairwell\|parking\|hallway\|lobby` | 2 | — | 0.4 | 4 | 1.5 |
| `INS_ADDITIONAL_INSURED` | `P_ADDITIONAL_INSURED` | 2 | — | 0.8 | 2 | 1.25 |
| `INS_SUBROGATION_WAIVER` | `P_SUBROGATION` | 3 | — | 0.3 | 3 | 1.25 |
| `INS_LIMITS_EXCESSIVE` | insurance minimum > $500k in window | 2 | — | 0.8 | 2 | 1.25 |
| `SUB_MASTER_LEASE_INDEMNITY` | `P_SUBLESSOR_INDEMNITY` ∧ `lease_type === "sublease"` ∧ ¬`document.master_lease_attached` | 2 | ✅ | 0.5 | 5 | 1.5 |

### 3.2 Nuclear / rights waivers

| rule_id | expr | tier | nuclear | lik | sev_override | asym |
|---|---|---|---|---|---|---|
| `NUC_CONFESSION_JUDGMENT` | `P_CONFESS_JUDGMENT` | 3 | ✅ | 0.2 | 5 | 1.5 |
| `NUC_RENT_ACCELERATION` | `P_ACCELERATE` | 1 | ✅ | 0.4 | 5 | 1.5 |
| `NUC_SELF_HELP_EVICTION` | `P_SELF_HELP` | 3 | ✅ | 0.3 | 5 | 1.5 |
| `NUC_WAIVE_NOTICE_CURE` | `P_WAIVE_NOTICE` ∧ ¬(statutory carve-out in window) | 3 | ✅ | 0.4 | 5 | 1.5 |
| `WAIVE_HABITABILITY` | `P_WAIVE_HABITABILITY` | 3 | ✅ | 0.4 | 5 | 1.5 |
| `NUC_PROPERTY_LIEN` | `P_LIEN` | 2 | ✅ | 0.2 | 5 | 1.5 |
| `NUC_UNILATERAL_MOD` | `P_UNILATERAL_MOD` | 3 | ✅ | 0.6 | 4 | 1.5 |
| `NUC_CRIME_FREE` | `P_CRIME_FREE` | 3 | — | 0.3 | 3 | 1.5 |
| `USE_ARREST_TERMINATION` | `P_ARREST` ∧ termination language | 3 | — | 0.6 | 5 | 1.5 |
| `RIGHTS_ESTOPPEL` | `P_ESTOPPEL` | 3 | — | 0.3 | 2 | 1.25 |
| `RIGHTS_SUBORDINATION` | `P_SUBORDINATION` ∧ ¬`non-?disturbance` | 3 | — | 0.2 | 3 | 1.25 |
| `RIGHTS_VAGUE_NUISANCE` | `P_NUISANCE` ∧ `P_SOLE_DISCRETION` | 3 | — | 0.4 | 4 | 1.5 |

### 3.3 Termination, renewal, holdover

| rule_id | expr | tier | nuclear | lik | sev_override | asym |
|---|---|---|---|---|---|---|
| `TERM_RELET_LIABILITY` | `P_RELET` ∧ tenant liability language ∧ ¬mitigation limit | 1 | — | 0.6 | | 1.25 |
| `TERM_RELET_MITIGATED` | `P_RELET` ∧ tenant liability language ∧ mitigation limit | 1 | — | 0.6 | | 1.25 |
| `TERM_LIQUIDATED_EXCESSIVE` | `P_LIQUIDATED` ∧ fee > 2× monthly rent | 1 | ✅ | 0.6 | | 1.5 |
| `TERM_LIQUIDATED_STANDARD` | `P_LIQUIDATED` ∧ fee ≤ 2× monthly rent | 1 | — | 0.6 | | 1.0 |
| `TERM_NO_EXIT_RIGHT` | no early-termination clause anywhere ∧ `term_months` ≥ 12 | 1 | — | 0.6 | 3 | 1.5 |
| `TERM_HOLDOVER_PENALTY` | `P_HOLDOVER` ∧ multiplier ≥ 1.5× rent | 1 | — | 0.4 | | 1.25 |
| `RENEW_AUTO_WITH_WINDOW` | `P_AUTO_RENEW` ∧ `P_NOTICE_WINDOW` ≥ 45 days | 1 | — | 1.0 | | 1.5 |
| `RENEW_AUTO_NO_EXIT` | `P_AUTO_RENEW` ∧ ¬`P_MONTH_TO_MONTH` ∧ no tenant termination right | 1 | ✅ | 0.8 | | 1.5 |
| `RENEW_NOTICE_ASYMMETRIC` | tenant notice window > landlord notice window | 1 | — | 1.0 | 2 | 1.5 |

### 3.4 Deposit

| rule_id | expr | tier | nuclear | lik | sev_override | asym |
|---|---|---|---|---|---|---|
| `DEP_NO_RETURN_DEADLINE` | `P_DEPOSIT` ∧ no return-timeline language | 1 | — | 0.8 | | 1.5 |
| `DEP_NONREFUNDABLE_LABELED_DEPOSIT` | `P_DEPOSIT` ∧ `P_NONREFUNDABLE` | 1 | — | 1.0 | | 1.5 |
| `DEP_AUTO_DEDUCTION` | `P_AUTO_DEDUCT` | 1 | — | 0.8 | | 1.5 |
| `DEP_NO_ITEMIZATION` | `P_DEPOSIT` ∧ no itemized-statement language | 1 | — | 0.8 | | 1.5 |
| `DEP_NORMAL_WEAR_CHARGED` | `P_DEPOSIT` ∧ `ordinary\|normal\s+wear` ∧ charge language | 1 | — | 0.8 | | 1.5 |

### 3.5 Fees and rent

| rule_id | expr | tier | nuclear | lik | sev_override | asym |
|---|---|---|---|---|---|---|
| `FEE_LATE_DAILY_COMPOUND` | `P_LATE_FEE` ∧ `P_DAILY_FEE` | 1 | — | 0.8 | | 1.25 |
| `FEE_NO_GRACE_PERIOD` | `P_LATE_FEE` ∧ no grace-period language | 1 | — | 0.8 | 2 | 1.25 |
| `FEE_JUNK_RECURRING` | `P_JUNK_FEE` | 1 | — | 1.0 | | 1.0 |
| `FEE_RUBS_ALLOCATION` | `P_RUBS` | 1 | — | 1.0 | 2 | 1.25 |
| `RENT_MIDTERM_INCREASE` | `P_ESCALATION` ∧ within fixed term | 1 | — | 0.6 | | 1.5 |
| `RENT_PAYMENT_METHOD_FEE` | fee attached to the only accepted payment method | 1 | — | 1.0 | 1 | 1.25 |

### 3.6 Liability, maintenance, use, entry, dispute

| rule_id | expr | tier | nuclear | lik | sev_override | asym |
|---|---|---|---|---|---|---|
| `LIAB_JOINT_SEVERAL` | `P_JOINT_SEVERAL` ∧ `tenant_count` > 1 | 2 | — | 0.4 | | 1.0 |
| `LIAB_GUARANTY_UNLIMITED` | `P_GUARANTY` ∧ no cap or term limit | 2 | — | 0.3 | 4 | 1.5 |
| `MAINT_SHIFT_MAJOR_SYSTEMS` | `P_REPAIR_TENANT` ∧ `P_HVAC_APPLIANCE` | 2 | — | 0.6 | | 1.5 |
| `MAINT_THRESHOLD_TENANT_PAYS` | `P_REPAIR_THRESHOLD` | 2 | — | 0.8 | | 1.25 |
| `MAINT_AS_IS` | `P_AS_IS` | 2 | — | 0.6 | 3 | 1.5 |
| `MAINT_ALTERATION_RESTORE` | `P_ALTERATION_RESTORE` | 2 | — | 0.6 | 2 | 1.25 |
| `USE_SUBLET_ABSOLUTE_BAN` | `P_SUBLET_BAN` ∧ ¬`consent` | 2 | — | 0.6 | 3 | 1.5 |
| `USE_SUBLET_SOLE_DISCRETION` | `P_SUBLET_BAN` ∧ `P_SOLE_DISCRETION` | 2 | — | 0.6 | 3 | 1.5 |
| `USE_GUEST_BECOMES_OCCUPANT` | `P_GUEST_LIMIT` ∧ threshold < 14 days per stay, or < 30 days when the limit is counted per year | 3 | — | 0.6 | 3 | 1.5 |
| `USE_GUEST_FEE` | `P_GUEST_FEE` | 3 | — | 0.4 | 4 | 1.5 |
| `ENTRY_NO_NOTICE` | `P_ENTRY` ∧ `P_NO_NOTICE_ENTRY` | 3 | — | 0.8 | 4 | 1.5 |
| `ENTRY_SHOWING_UNRESTRICTED` | `P_ENTRY` ∧ `show\w+[^.]{0,40}prospective` ∧ no notice period | 3 | — | 0.6 | 3 | 1.5 |
| `DISP_ARBITRATION_MANDATORY` | `P_ARBITRATION` ∧ `binding\|mandatory\|exclusive` | 3 | — | 0.4 | 4 | 1.25 |
| `DISP_CLASS_WAIVER` | `P_CLASS_WAIVER` | 3 | — | 0.3 | 3 | 1.5 |
| `DISP_JURY_WAIVER` | `P_JURY_WAIVER` | 3 | — | 0.4 | 3 | 1.5 |
| `DISP_FEES_ONE_WAY` | `P_ATTORNEY_FEES` ∧ ¬`P_PREVAILING_PARTY` ∧ landlord-only recovery | 3 | — | 0.4 | 4 | 1.5 |
| `DISP_VENUE_DISTANT` | `P_VENUE` ∧ venue outside property's county | 3 | — | 0.3 | 3 | 1.5 |

### 3.7 Sublease-specific

Only evaluated when `lease_type === "sublease"`.

| rule_id | expr | tier | nuclear | lik | sev_override | asym |
|---|---|---|---|---|---|---|
| `SUB_MASTER_NOT_ATTACHED` | `P_MASTER_LEASE` ∧ ¬`document.master_lease_attached` | 1 | — | 1.0 | 4 | 1.5 |
| `SUB_NO_LANDLORD_CONSENT` | no landlord/owner written-consent language | 1 | — | 0.8 | 5 | 1.5 |
| `SUB_DEPOSIT_HELD_BY_SUBLESSOR` | `P_DEPOSIT` ∧ held by sublessor, not owner | 1 | — | 0.8 | | 1.5 |
| `SUB_TERM_EXCEEDS_MASTER` | sublease end date > master lease end date | 1 | — | 0.6 | 5 | 1.5 |
| `SUB_NO_DEFAULT_PROTECTION` | no clause protecting subtenant if sublessor defaults | 1 | — | 0.4 | 5 | 1.5 |

---

## 4. Redline templates

Keyed by `rule_id`. Interpolate `{rent}`, `{state}`, `{deposit}` from `LeaseContext`. Full set lives in code as a map; these are the shapes.

| rule_id | action | ask | fallback |
|---|---|---|---|
| `IND_COVERS_LANDLORD_NEGLIGENCE` | `add_carveout` | Add an exception so the indemnity excludes claims arising from the Landlord's own negligence or willful misconduct. | Cap total indemnity exposure at one month's rent. |
| `IND_DEFEND_UNCAPPED` | `strike` | Remove the duty to defend; indemnity alone is enough. | Cap defense costs at {rent}. |
| `RENEW_AUTO_WITH_WINDOW` | `replace` | Shorten the notice window to 30 days and add a requirement that the Landlord send a written reminder 60 days before the deadline. | Keep the window but require the reminder. |
| `TERM_RELET_LIABILITY` | `replace` | Replace open-ended re-let liability with a flat early termination fee of two months' rent. | Add a duty for the Landlord to make reasonable efforts to re-rent, with your liability ending when a new tenant takes possession. |
| `DEP_NO_RETURN_DEADLINE` | `add_cap` | Add a written deadline of 21 days after move-out for return of the deposit with an itemized statement of any deductions. | Any deadline plus the itemization requirement. |
| `DISP_FEES_ONE_WAY` | `replace` | Make the attorney's fees clause mutual by adding "prevailing party." | Strike the clause entirely. |
| `MAINT_SHIFT_MAJOR_SYSTEMS` | `strike` | Remove tenant responsibility for HVAC, plumbing, and appliances; these are building systems. | Cap tenant repair responsibility at $100 per incident and exclude anything that fails from normal use. |
| `LIAB_JOINT_SEVERAL` | `negotiate` | Ask for each tenant to be liable only for their proportionate share of rent. | Accept joint liability but ask for a written roommate-replacement process. |
| `SUB_MASTER_NOT_ATTACHED` | `request_disclosure` | Ask for a copy of the master lease before signing — you are agreeing to terms you have not seen. | — |
| `ENTRY_NO_NOTICE` | `replace` | Add a requirement of 24 hours' written notice before entry except in genuine emergencies. | — |

When `already_signed === true`, swap in `post_signing_note`. Examples: for `DEP_*`, photograph every room and email the file to the landlord with a timestamp. For `MAINT_*`, put every repair request in writing and keep the thread. For `RENEW_AUTO_WITH_WINDOW`, calendar the notice deadline immediately.

---

## 5. Deviation notes

Replaces the jurisdiction table. Each `rule_id` carries a fixed `status` and `norm_note` that populate `Deviation` in `SCHEMA.md` §3.3. These are observations about what ordinary residential leases contain — not legal claims — so they need no verification process and no per-state upkeep.

`status` scale: `standard` (common and usually fine), `uncommon` (appears regularly but worth noticing), `aggressive` (clearly landlord-favorable, negotiable), `rare` (seldom seen in residential leases at all).

### 5.1 Indemnity and insurance

| rule_id | status | norm_note |
|---|---|---|
| `IND_COVERS_LANDLORD_NEGLIGENCE` | rare | Most residential leases limit indemnity to harm the tenant or their guests caused. Extending it to the landlord's own conduct is unusual. |
| `IND_DEFEND_UNCAPPED` | uncommon | Large landlords' form leases often add a duty to defend on top of indemnity; smaller landlords' leases usually do not, and a dollar cap is rare either way. (Demoted from nuclear 2026-09-16: on real management-company leases this fires on boilerplate limited to claims the tenant caused.) |
| `IND_BROAD_SCOPE` | aggressive | "Any and all claims" language sweeps in events well beyond what the tenant controls. |
| `IND_ONE_WAY` | uncommon | Residential indemnity is usually one-directional, but the absence of any reciprocal obligation is worth seeing. |
| `IND_SURVIVES_INDEFINITELY` | aggressive | Obligations that outlive the lease usually carry a time limit. This one does not. |
| `IND_COMMON_AREAS` | rare | Common areas are maintained by the landlord, so tenant indemnity for injuries there is out of step with who controls the space. |
| `INS_ADDITIONAL_INSURED` | standard | Naming the landlord as an additional insured is routine, though it shifts claims onto your policy. |
| `INS_SUBROGATION_WAIVER` | uncommon | Waiving subrogation blocks your insurer from recovering from the landlord, which raises your future premiums. |
| `INS_LIMITS_EXCESSIVE` | uncommon | Typical residential leases ask for $100k–$300k liability coverage. Higher minimums can be hard to obtain. |
| `SUB_MASTER_LEASE_INDEMNITY` | rare | Agreeing to cover obligations under a contract you have not been shown is unusual in any agreement. |

### 5.2 Nuclear and rights waivers

| rule_id | status | norm_note |
|---|---|---|
| `NUC_CONFESSION_JUDGMENT` | rare | Almost never appears in modern residential leases. |
| `NUC_RENT_ACCELERATION` | rare | Common in commercial leases, seldom in residential ones. |
| `NUC_SELF_HELP_EVICTION` | rare | Standard residential leases route removal through a court process. |
| `NUC_WAIVE_NOTICE_CURE` | rare | Leases normally give you a defined window to fix a problem before termination. (2026-09-16: does not fire when the waiver preserves notice the law requires — a very common form-lease carve-out.) |
| `TERM_RELET_MITIGATED` | standard | Leases commonly make you cover rent after you leave early, ending when the unit is re-rented. This one includes that limit, which is the ordinary form. (Split from `TERM_RELET_LIABILITY` 2026-09-16.) |
| `WAIVE_HABITABILITY` | rare | Leases typically state the landlord's maintenance obligations rather than disclaim them. |
| `NUC_PROPERTY_LIEN` | rare | Claiming a security interest in a tenant's belongings is far outside ordinary residential practice. |
| `NUC_UNILATERAL_MOD` | aggressive | Most leases require both signatures to change terms mid-lease. |
| `NUC_CRIME_FREE` | standard | Crime-free addenda are common in large-landlord leases and often required by the city. The part worth reading is what counts as a trigger. (Demoted from nuclear 2026-09-16 and narrowed to the addendum itself.) |
| `USE_ARREST_TERMINATION` | aggressive | Most crime-free addenda limit termination to proven criminal activity. This one lets the landlord act on an arrest or police contact alone, before any conviction. (Split from `NUC_CRIME_FREE` 2026-09-16; serious, not nuclear.) |
| `RIGHTS_ESTOPPEL` | uncommon | A commercial-lease device that occasionally migrates into residential forms. |
| `RIGHTS_SUBORDINATION` | uncommon | Without a non-disturbance provision, a foreclosure can end your tenancy. |
| `RIGHTS_VAGUE_NUISANCE` | aggressive | Termination triggers are normally defined; sole-discretion standards are not. |

### 5.2b Use and guests

| rule_id | status | norm_note |
|---|---|---|
| `USE_GUEST_FEE` | rare | Residential leases usually limit how long a guest may stay. Charging a nightly fee for a guest is unusual, and the amount is often large relative to rent. |

### 5.3 Defaults for the remaining families

Rules outside §5.1–5.2 default to these until a specific note is written. Add the specific note when you implement the rule.

| Family | Default status | Default norm_note |
|---|---|---|
| `TERM_*`, `RENEW_*` | uncommon | Exit and renewal terms vary widely between leases; this one is more restrictive than most. |
| `DEP_*` | uncommon | Deposit handling varies, but most leases state a return timeline and itemize deductions. |
| `FEE_*`, `RENT_*` | standard | Fee structures vary between landlords; this one adds cost beyond base rent. |
| `LIAB_*`, `MAINT_*`, `USE_*`, `ENTRY_*` | uncommon | This shifts more responsibility to the tenant than a typical residential lease does. |
| `DISP_*` | standard | Arbitration and venue clauses are widespread, though they change how disputes get resolved. |
| `SUB_*` | aggressive | Subleases routinely leave the subtenant with less protection than a direct lease would. |

Keep these short and factual. "Most leases don't do this" is defensible. "This is illegal" is not, and it's the sentence that would drag the attorney review back in.

---

## 6. Missing-clause checklist

Evaluated against the whole document. Only flag when silence is worse for the tenant than a term comparable leases usually include. `risk_points` feeds `missing_component` in `SCHEMA.md` §5.5.

| rule_id | expected | risk_points | ask |
|---|---|---|---|
| `MISS_DEPOSIT_RETURN_WINDOW` | Deadline for returning the deposit | 10 | Ask for a written return deadline with an itemized statement. |
| `MISS_DEPOSIT_ITEMIZATION` | Requirement to itemize deductions | 8 | Ask for itemized receipts for any deduction. |
| `MISS_REPAIR_RESPONSE_WINDOW` | Landlord response time for repairs | 6 | Ask for 72 hours on habitability issues, 14 days otherwise. |
| `MISS_ENTRY_NOTICE` | Notice required before entry | 7 | Ask for 24 hours' written notice except emergencies. |
| `MISS_EARLY_TERMINATION` | Any way to exit early | 12 | Ask for a defined buyout, typically two months' rent. |
| `MISS_MITIGATION_DUTY` | Landlord duty to re-rent after you leave | 8 | Ask that your liability end when a new tenant takes possession. |
| `MISS_HABITABILITY_ACK` | Statement that the unit will be habitable | 5 | Ask for an express habitability and maintenance obligation. |
| `MISS_MOVE_IN_CONDITION` | Move-in inspection or condition checklist | 9 | Ask for a signed move-in checklist with photos attached. |
| `MISS_UTILITIES_ALLOCATION` | Who pays which utility | 6 | Ask for each utility to be listed by name with the responsible party. |
| `MISS_RENEWAL_TERMS` | What happens at end of term | 5 | Ask for it to convert to month-to-month with 30 days' notice either way. |
| `MISS_ROOMMATE_REPLACEMENT` | Process to swap a roommate (`tenant_count` > 1) | 6 | Ask for a written replacement process that releases the departing tenant. |
| `MISS_NOTICE_ADDRESS` | Where to send legal notices | 4 | Ask for a named address and email for notices. |

---

## 7. LLM classification contract

The model sees one candidate span plus 300 chars of surrounding context, and the `rule_id` that fired. It does three jobs: confirm or reject the match, pick one classification enum, and write the prose fields.

### 7.1 Response shape

```json
{
  "confirmed": true,
  "classification": "indemnity_covers_landlord_negligence",
  "headline": "string, max 60 chars",
  "plain_english": "1–2 sentences, second person",
  "why_it_matters": "2–3 sentences, one concrete scenario",
  "worst_case_note": "short phrase",
  "one_way": true,
  "has_cap": false,
  "extracted_values": { "days": null, "multiple": null, "amount_cents": null, "percent": null },
  "confidence": "high"
}
```

`confirmed: false` drops the candidate entirely. This is the false-positive filter — the patterns in §2 are intentionally loose, and this is where "indemnify" in a definitions section gets rejected.

`extracted_values` is how numbers get out of the text. The model reports what the clause *says* (90 days, 2× rent, $75). Application code decides what that *means* (severity, exposure, cap violations). The model never computes.

`one_way` and `has_cap` feed the asymmetry multiplier and the `is_uncapped` flag.

### 7.2 Prompt constraints

Put these in the system prompt for the classification call:

- Output only the JSON object, no prose, no code fences.
- Never state that a clause is illegal, void, or unenforceable, and never reference any statute, state, or legal right. Describe only what the clause does. This is the single most important constraint in the prompt — with the jurisdiction layer removed, the model is the only remaining place legal conclusions could leak into the output.
- Never give advice about what the user should do — the redline comes from a template, not from you.
- If the span does not actually contain the risk described by the rule, set `confirmed: false`.
- Write at roughly an eighth-grade reading level. No legal terms without a plain-English gloss in the same sentence.
- Second person. "You pay," not "the tenant pays."

### 7.3 Batching

Batch 8 spans per call. One JSON array in, one JSON array out, positionally aligned. Retry a malformed response once; on second failure, emit the flag with template-only prose and `llm_confidence: "low"`.

---

## 8. Adding a rule

1. Add pattern primitives to §2 if needed.
2. Add the row to §3 with tier, likelihood, nuclear, asymmetry.
3. Add a redline template to §4 — a rule with no redline is half a feature.
4. Add a `status` and `norm_note` to §5, or accept the family default.
5. Add a fixture lease containing the clause and a golden-file test asserting the flag fires and the score lands in the expected band.
6. If the rule is `nuclear`, add a test asserting `overall ≥ 76` on an otherwise clean lease.

Rules are additive. Never delete one; deprecate with `active: false` so historical analyses stay reproducible.

---

## 9. Known limitations to write down now

- **Addenda and incorporated documents.** Leases routinely incorporate rules-and-regulations documents by reference. If they aren't uploaded, you are analyzing part of the agreement. Detect `incorporated by reference` and surface it as a missing-document warning.
- **Handwritten modifications.** Cross-outs and margin notes survive OCR badly and can reverse a clause's meaning. Flag low OCR confidence loudly.
- **Commercial leases.** The deviation notes in §5 describe residential norms, and most of them are simply wrong for commercial leases — acceleration and estoppel clauses are ordinary there. Gate `lease_type === "commercial"` out of the product for now.
- **Rent-controlled and subsidized units.** Different rule sets entirely. Worth a context question once you have volume.
