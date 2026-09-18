# SCHEMA.md — inspectmylease.com analysis engine

Contract between the analysis pipeline and everything downstream (API, UI, PDF export).
Implement against this file. Do not change field names or scoring math without bumping `schema_version`.

---

## 0. Non-negotiable invariants

These exist because the product dies the moment a user re-uploads the same lease and gets a different number.

1. **The LLM never emits a number.** No scores, no dollar amounts, no percentages. It classifies into enums and writes prose. Every numeric field in this schema is computed in application code.
2. **Same document + same `LeaseContext` = byte-identical `score` object.** Enforce with a golden-file test suite. The model's confirm/reject decision was measured varying between runs at `temperature: 0` (2026-09-16), so this holds end to end only with a classification cache: each decision is stored under `sha256(model + prompt fingerprint + rule_id + normalized_excerpt)` and reused, so a clause is never re-asked. Without the cache the invariant holds only for the pattern-only path.
3. **LLM calls run at `temperature: 0`** and receive only the candidate clause span plus surrounding context, never the whole document.
4. **Every flag traces to a `rule_id`.** If the pattern pass didn't surface a span, there is no flag. The model classifies candidates; it does not go hunting.
5. **`flag.id` is stable** across runs: `sha256(rule_id + normalized_excerpt)[:16]`. Not a UUID, not an array index.
6. **No legal conclusions anywhere in the output.** The engine describes what clauses do and how far they deviate from ordinary practice. It does not assert that anything is illegal, void, or unenforceable, and it does not vary by state. There is no jurisdiction layer, so scores do not depend on `input.state`.

---

## 1. Top-level object

```ts
interface AnalysisResult {
  schema_version: "1.2.0";
  analysis_id: string;              // uuid v7
  created_at: string;               // ISO 8601 UTC
  input: LeaseContext;
  document: DocumentMeta;
  score: ScoreResult;
  flags: Flag[];                    // sorted by scoring.normalized DESC, then tier ASC
  missing: MissingClause[];
  summary: Summary;
  disclaimer: string;               // constant, see §9
}
```

---

## 2. Input

```ts
interface LeaseContext {
  state: string | null;             // USPS 2-letter, uppercase. Collected, not used in scoring (see §0.6)
  city: string | null;
  lease_type: "direct" | "sublease" | "roommate" | "commercial" | "unknown";
  monthly_rent_cents: number | null;
  deposit_cents: number | null;
  term_months: number | null;
  tenant_count: number | null;      // drives joint-and-several weighting
  already_signed: boolean | null;   // switches redline copy to "document this" mode
  move_in_date: string | null;      // ISO date
}
```

`monthly_rent_cents` missing ⇒ `exposure.amount_cents` is null everywhere and the UI shows rent multiples only. Severity still computes (it keys off the multiple, not the dollar figure).

```ts
interface DocumentMeta {
  page_count: number;
  word_count: number;
  extraction_method: "native_pdf" | "ocr" | "docx" | "pasted_text";
  extraction_confidence: number;    // 0.0–1.0
  truncated: boolean;               // true if doc exceeded processing cap
  master_lease_attached: boolean;   // sublease analyses only
}
```

If `extraction_method === "ocr"` and `extraction_confidence < 0.85`, set `summary.reliability_warning` and suppress nothing — but the UI must surface that clause text may be garbled.

---

## 3. Flag

```ts
interface Flag {
  id: string;                       // sha256(rule_id + normalized_excerpt)[:16]
  rule_id: string;                  // e.g. "IND_DEFEND_UNCAPPED"
  category: Category;
  tier: 1 | 2 | 3 | 4;
  nuclear: boolean;                 // see §6.1

  excerpt: string;                  // verbatim, max 400 chars, ellipsized at clause bounds
  span: { start: number; end: number; page: number | null };

  headline: string;                 // <= 60 chars, e.g. "You pay their legal fees"
  plain_english: string;            // 1–2 sentences, second person, no legalese
  why_it_matters: string;           // 2–3 sentences, concrete scenario

  exposure: Exposure;
  scoring: Scoring;
  deviation: Deviation;
  redline: Redline;
  detection: Detection;
}
```

```ts
type Category =
  | "deposit"
  | "termination"          // early exit, buyout, acceleration, holdover
  | "renewal"              // auto-renew, notice windows
  | "fees"                 // late, NSF, admin, RUBS, hidden recurring
  | "rent"                 // escalation, mid-term increase
  | "maintenance"          // repair shifting, response windows
  | "liability"            // joint-and-several, personal guarantees
  | "indemnity"            // hold harmless, duty to defend, insurance
  | "dispute"              // arbitration, jury waiver, venue, fee shifting
  | "rights_waiver"        // habitability, notice/cure, self-help consent
  | "entry"                // landlord access
  | "use"                  // guests, occupancy, pets, alterations, crime-free
  | "sublease_specific";   // master lease exposure, sublessor default risk
```

### 3.1 Exposure

```ts
interface Exposure {
  basis: "deposit" | "monthly_rent" | "remaining_term" | "fixed_fee" | "uncapped" | "non_monetary";
  multiple_of_rent: number | null;  // computed from clause terms + context
  amount_cents: number | null;      // multiple_of_rent * monthly_rent_cents, or explicit fee
  is_uncapped: boolean;             // duty to defend, unlimited indemnity
  worst_case_note: string;          // "if you break the lease in month 3"
}
```

`is_uncapped: true` forces `scoring.severity = 5` regardless of computed multiple.

### 3.2 Scoring

```ts
interface Scoring {
  severity: 1 | 2 | 3 | 4 | 5;
  likelihood: number;               // 0.2–1.0, from rule table, one decimal
  asymmetry: number;                // 1.0 | 1.25 | 1.5
  raw: number;                      // see §5.4
  normalized: number;               // 0–100 integer
  band: "standard" | "negotiate" | "significant" | "lawyer";
}
```

### 3.3 Deviation

Replaces the jurisdiction layer. This describes how far the clause sits from ordinary market practice — an observation, not a legal conclusion.

```ts
interface Deviation {
  status: "standard" | "uncommon" | "aggressive" | "rare";
  norm_note: string;                // "Most residential leases exclude the landlord's own negligence from indemnity."
}
```

`status` and `norm_note` are fixed per `rule_id` in the rule table. Neither the model nor runtime code generates them.

Copy rule: describe what is typical and what this clause does differently. Never assert that a clause is illegal, void, or unenforceable — not in this field and not anywhere else in the output. See §9.

### 3.4 Redline

```ts
interface Redline {
  action: "strike" | "replace" | "add_carveout" | "add_cap" | "request_disclosure" | "negotiate";
  ask: string;                      // one sentence the user can send as-is
  suggested_language: string | null;// paste-ready replacement clause
  fallback: string | null;          // what to accept if they refuse the full ask
  post_signing_note: string | null; // populated when already_signed === true
}
```

When `input.already_signed === true`, the UI leads with `post_signing_note` ("photograph every room before move-in and email the landlord the file — this clause makes deposit disputes turn on your evidence") and demotes `suggested_language`.

### 3.5 Detection

```ts
interface Detection {
  method: "pattern" | "pattern_llm";
  pattern_ids: string[];
  llm_classification: string | null;// enum value the model returned
  llm_confidence: "high" | "medium" | "low" | null;
}
```

`llm_confidence: "low"` ⇒ flag still renders but multiplies `likelihood` by 0.8 and sets a UI "needs review" marker.

---

## 4. Missing clauses

Absence is a finding. These are generated by checking a required-clause checklist against the document, not by the pattern pass.

```ts
interface MissingClause {
  rule_id: string;                  // "MISS_DEPOSIT_RETURN_WINDOW"
  category: Category;
  expected: string;                 // "A deadline for returning your security deposit"
  why_it_matters: string;
  norm_note: string | null;         // what comparable leases usually include here
  risk_points: number;              // 3–12, contributes to rollup at reduced weight
  ask: string;                      // how to get it added
}
```

A missing clause is only a finding when silence creates ambiguity a landlord can exploit, or when comparable leases routinely include the term. Don't flag absences that make no practical difference.

---

## 5. Scoring math

All of this lives in application code. Pure functions, no I/O, unit tested.

### 5.1 Severity — from dollar exposure

Keyed on `exposure.multiple_of_rent`:

| Multiple of monthly rent | Severity |
|---|---|
| < 0.5 | 1 |
| 0.5 – 1.5 | 2 |
| 1.5 – 4 | 3 |
| 4 – 9 | 4 |
| > 9, uncapped, or eviction/credit/judgment consequence | 5 |

Non-monetary clauses (entry rights, guest limits) map by the `severity_override` column in the rule table.

### 5.2 Likelihood — from the rule table

Fixed per `rule_id`, one decimal, 0.2–1.0. How often the clause actually fires in a normal tenancy.

| Value | Meaning | Example |
|---|---|---|
| 1.0 | Fires in nearly every tenancy | auto-renewal notice window |
| 0.8 | Fires whenever a common event occurs | deposit deduction terms |
| 0.6 | Fires on a foreseeable event | early termination |
| 0.4 | Fires on dispute | arbitration, fee shifting |
| 0.2 | Rare but catastrophic | confession of judgment |

### 5.3 Asymmetry

| Value | Condition |
|---|---|
| 1.0 | Obligation runs both ways |
| 1.25 | One-way, but with limits or carve-outs |
| 1.5 | One-way and unlimited, or landlord sole discretion |

### 5.4 Normalization

```
raw        = (severity / 5) * likelihood * asymmetry
normalized = round(100 * raw / 1.5)          // 1.5 = theoretical max raw
```

Clamp to [0, 100]. Band thresholds: `0–30 standard`, `31–55 negotiate`, `56–75 significant`, `76–100 lawyer`.

There is deliberately no enforceability term. Whether a clause would survive a court challenge is a legal question this engine does not answer, and a clause a landlord can act on costs you something regardless of how it would eventually be ruled on.

### 5.5 Rollup — never average

Averaging lets twelve minor annoyances outvote one confession-of-judgment clause. Use a saturating probabilistic combine plus a nuclear floor.

```
tier_weight = { 1: 1.0, 2: 0.8, 3: 0.7, 4: 0.5 }

contribution_r = (normalized_r/100) * tier_weight[tier_r] * deviation_weight[status_r]
                 once per rule_id, at its largest value across the clauses it fired on
deviation_weight = { standard: 0.5, uncommon: 0.75, aggressive: 1.0, rare: 1.0 }
aggregate = 100 * min(1, Σ_i c_i * 0.5^i)   over non-nuclear rules sorted by c desc
            (1.2.0: worst clause counts fully, each next one half as much;
            replaced the saturating product, which sent every long
            management-company lease to 94–99 on eleven small flags)
missing_component = min(15, sum(missing[].risk_points) * 0.6)
aggregate = min(100, aggregate + missing_component)

nuclear_floor = nuclear flags present
                ? max(76, max(normalized over nuclear flags))
                : 0

overall = min(100, max(aggregate, nuclear_floor))
```

Properties this gives you, worth asserting in tests: monotonic (adding a flag never lowers the score), bounded (no runaway on long leases), order-independent, and a single nuclear clause always lands in the red band.

```ts
interface ScoreResult {
  overall: number;                  // 0–100
  band: "standard" | "negotiate" | "significant" | "lawyer";
  aggregate_component: number;
  nuclear_floor: number;
  missing_component: number;
  category_scores: Record<Category, number>;   // same combine, per category
  total_exposure_cents: number | null;         // sum of non-overlapping worst cases
  flag_counts: { tier1: number; tier2: number; tier3: number; tier4: number; nuclear: number };
}
```

`category_scores` is what the UI renders under the meter. A bare "72/100" reads arbitrary; the breakdown is what makes it credible.

---

## 6. Nuclear clauses

### 6.1 Definition

`nuclear: true` is set by the rule table, not computed. It means: this clause alone justifies not signing, and the overall meter must not average it away.

Initial set — confession of judgment / cognovit, rent acceleration on default, self-help eviction or lockout consent, waiver of notice and right to cure, waiver of habitability, blanket lien on personal property, unilateral mid-term modification, liquidated damages grossly exceeding actual loss, indefinite auto-rollover with no tenant exit, indemnity covering the landlord's own negligence. (1.1.0: crime-free / one-strike addenda are no longer nuclear; the arrest-or-police-contact variant scores as serious via `USE_ARREST_TERMINATION`; an uncapped duty to defend limited to claims the tenant caused is no longer nuclear; a duty to defend that also covers the landlord's own negligence still is, via the landlord-negligence rule.)

For `lease_type === "sublease"`, add: indemnifying the sublessor for master-lease obligations the user has not been shown. This scores at the ceiling — unbounded liability under a contract you've never read.

### 6.2 UI contract

Any `nuclear: true` flag renders a persistent banner above the meter. It is not collapsible and does not scroll out of the flag list.

---

## 7. Summary object

```ts
interface Summary {
  verdict_line: string;             // one sentence, plain, no hedging
  top_three: string[];              // flag ids, highest normalized
  biggest_dollar_risk: string | null;
  reliability_warning: string | null;
  lease_kind_warning: string | null;// 1.1.0: set when the document reads like a commercial lease (norms here are residential); a warning, not a refusal
  negotiation_email: string;        // assembled from redline.ask of top flags
}
```

`negotiation_email` is the retention hook. Everyone can tell a user their lease is bad; almost nothing hands them what to send the landlord on Tuesday morning.

---

## 8. Pipeline order

1. Extract text, record `DocumentMeta`, normalize whitespace, preserve char offsets.
2. Deterministic pattern pass → candidate spans with `rule_id` and `pattern_ids`.
3. Required-clause checklist → `MissingClause[]`.
4. Batch candidates to the LLM, `temperature: 0`, one call per batch of ~8 spans. Model returns: classification enum, `headline`, `plain_english`, `why_it_matters`, `worst_case_note`, `llm_confidence`. **Nothing numeric.**
5. Code computes `exposure` and `scoring`, and copies `deviation` and `redline` from the rule table (template per `rule_id`, interpolated with context).
6. Code computes `ScoreResult`.
7. Assemble, sort, emit.

Step 2 is what keeps token cost sane on a 40-page lease and what makes step 6 reproducible.

---

## 9. Disclaimer constant

```
This tool provides general information about lease terms and is not legal advice.
It does not create an attorney-client relationship and cannot account for every fact
of your situation. Laws vary by state and city and change over time. For advice about
your specific lease, consult a licensed attorney or your local tenants' rights organization.
```

Renders in the analysis flow above the results, not only in the footer.

**Leak guard (1.2.0).** Every prose field the model returns is checked against
`/illegal|unenforceable|\bvoid\w*|violat\w*|your right|statute|U\.S\.C\.|Civ\. Code|§/i`
before it is used. A hit drops that flag to template prose with
`llm_confidence: "low"`. `void` carries a word boundary so ordinary words such
as "avoid" do not trip it, while `violat\w*` catches every form of "violate".

**Copy rule enforced in prose fields:** describe what the clause does and how it compares to ordinary practice. Never characterize it legally. Write "most residential leases exclude the landlord's own negligence from indemnity" — not "this clause is illegal" or "this is unenforceable in your state." Describing a contract and market norms is information. Telling a specific person what the law gives them and how their contract measures against it is where this starts to look like practicing law without a license.

This is the reason there is no jurisdiction layer. The moment the output makes state-law assertions, those assertions need to be verified and kept current by someone qualified, and stale ones are worse than none.

---

## 10. Example

```json
{
  "schema_version": "1.2.0",
  "analysis_id": "0192f3a1-...",
  "created_at": "2026-09-15T18:22:04Z",
  "input": {
    "state": "CA", "city": "San Diego", "lease_type": "direct",
    "monthly_rent_cents": 240000, "deposit_cents": 480000,
    "term_months": 12, "tenant_count": 2, "already_signed": false,
    "move_in_date": "2026-10-01"
  },
  "document": {
    "page_count": 24, "word_count": 11402, "extraction_method": "native_pdf",
    "extraction_confidence": 0.98, "truncated": false, "master_lease_attached": false
  },
  "score": {
    "overall": 81, "band": "lawyer",
    "aggregate_component": 67, "nuclear_floor": 81, "missing_component": 7,
    "category_scores": { "indemnity": 81, "termination": 64, "deposit": 52, "fees": 38 },
    "total_exposure_cents": null,
    "flag_counts": { "tier1": 4, "tier2": 3, "tier3": 5, "tier4": 2, "nuclear": 1 }
  },
  "flags": [
    {
      "id": "a3f19c7e2b4d8016",
      "rule_id": "IND_DEFEND_UNCAPPED",
      "category": "indemnity",
      "tier": 2,
      "nuclear": true,
      "excerpt": "Tenant shall indemnify, defend and hold Landlord harmless from any and all claims, damages, and expenses, including attorneys' fees, arising out of or related to Tenant's occupancy, regardless of cause.",
      "span": { "start": 41203, "end": 41398, "page": 14 },
      "headline": "You pay their lawyers, even if it's their fault",
      "plain_english": "If anyone sues your landlord over anything connected to your unit, you have to hire and pay lawyers to defend them — and the wording covers claims caused by the landlord, not just by you.",
      "why_it_matters": "A visitor slips on an unlit stairwell the landlord never fixed and sues. Under this clause you fund the defense from the first invoice, before anyone decides who was at fault. There is no dollar cap, so the exposure is not bounded by your rent.",
      "exposure": {
        "basis": "uncapped", "multiple_of_rent": null, "amount_cents": null,
        "is_uncapped": true,
        "worst_case_note": "unlimited — legal defense costs are not capped by this lease"
      },
      "scoring": {
        "severity": 5, "likelihood": 0.4, "asymmetry": 1.5,
        "raw": 0.6, "normalized": 40, "band": "negotiate"
      },
      "deviation": {
        "status": "aggressive",
        "norm_note": "Most residential leases limit indemnity to harm the tenant caused, and do not include a duty to defend."
      },
      "redline": {
        "action": "add_carveout",
        "ask": "Please add an exception so the indemnity does not cover claims caused by the Landlord's own negligence or willful misconduct, and remove the duty to defend.",
        "suggested_language": "Tenant shall indemnify and hold Landlord harmless from claims arising from Tenant's negligence or willful misconduct, excluding any claim arising in whole or in part from the negligence or willful misconduct of Landlord or its agents. Tenant shall have no duty to defend.",
        "fallback": "If they refuse to strike the duty to defend, ask for a cap of one month's rent on defense costs.",
        "post_signing_note": null
      },
      "detection": {
        "method": "pattern_llm",
        "pattern_ids": ["P_HOLD_HARMLESS", "P_DEFEND_DUTY", "P_REGARDLESS_OF_CAUSE"],
        "llm_classification": "indemnity_covers_landlord_negligence",
        "llm_confidence": "high"
      }
    }
  ],
  "missing": [
    {
      "rule_id": "MISS_REPAIR_RESPONSE_WINDOW",
      "category": "maintenance",
      "expected": "A deadline for the landlord to respond to repair requests",
      "why_it_matters": "With no stated window, there is no clear point at which a slow repair becomes a breach you can act on.",
      "norm_note": "Leases commonly state a response time for repair requests; this one does not.",
      "risk_points": 6,
      "ask": "Ask for a written 72-hour response window for habitability issues and 14 days for non-urgent repairs."
    }
  ],
  "summary": {
    "verdict_line": "This lease shifts unusual risk onto you — one clause is severe enough to get reviewed before you sign.",
    "top_three": ["a3f19c7e2b4d8016", "...", "..."],
    "biggest_dollar_risk": "a3f19c7e2b4d8016",
    "reliability_warning": null,
    "lease_kind_warning": null,
    "negotiation_email": "Hi — before signing I'd like to discuss a few terms..."
  },
  "disclaimer": "This tool provides general information about lease terms and is not legal advice..."
}
```

Note in the example: `normalized` is 40 but the flag is `nuclear`, so `nuclear_floor` lifts `overall` to 81. That's the intended behavior — low-frequency, unbounded-consequence clauses must not get averaged into the background.

---

## 11. Test fixtures to build first

- Clean lease, no flags → `overall` under 15, no nuclear banner
- Lease with 12 tier-3 and tier-4 flags only → `overall` in the negotiate band, never `lawyer`
- Clean lease + one confession-of-judgment clause → `overall` ≥ 76
- Same lease uploaded twice → identical `score` object, identical `flag.id` set
- Same lease, `state: "CA"` vs `state: null` → identical scores (state must not affect output)
- Sublease with no master lease attached → `sublease_specific` flags present
- OCR'd scan at 0.7 confidence → `reliability_warning` set, analysis still returns
