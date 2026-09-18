# How this works, and why it isn't a wrapper

Most "AI reads your document" products are one call: paste the document into a
prompt, ask the model what's wrong, render what comes back. The model is the
product. If it hallucinates, the product hallucinates. If it answers
differently on Tuesday, the product does too. There is nothing underneath.

This is the opposite arrangement. There is an engine — a rule table, a pattern
pass, an exposure model and a scoring formula — and the model is one bounded
stage inside it. **The engine produces a complete, scored report with no model
involved at all.** The model makes it more accurate and better written. It does
not make it work.

The shortest proof, run against the hostile-lease fixture with zero API calls:

```
score 84 | band lawyer | 25 findings | 9 nuclear | 11 categories scored
total exposure $82,200
first finding: "The lease renews on its own with no way for you to stop it"
detection method: pattern   llm_confidence: null
```

Every number and every sentence there came from code and from human-written
copy. No model was asked anything.

---

## The pipeline

```
lease text
    │
    ▼
1. extract        PDF / DOCX / text → plain text, with a confidence score
    │
    ▼
2. pattern pass   55 patterns → candidate spans, each tagged with the rule
    │             it might satisfy.  DETERMINISTIC
    │
    ▼
3. context gates  drop candidates that this lease cannot have: sublease-only
    │             rules on a direct lease, and so on.  DETERMINISTIC
    │
    ▼
4. classification THE ONLY MODEL STEP. Per candidate: "does this span really
    │             contain this risk?" plus any numbers the clause states.
    │             Yes/no and a few integers. Nothing else.
    │
    ▼
5. exposure       what the clause could cost, from the rule's exposure model
    │             and the tenant's own rent and deposit.  DETERMINISTIC
    │
    ▼
6. scoring        severity × likelihood × asymmetry per finding, then a
    │             rollup into one 0-100 score and a band.  DETERMINISTIC
    │
    ▼
7. prose          how each finding reads. Templates by default; model prose
                  once the report is paid for.
```

Five of the seven stages are pure functions. Stage 4 is the model. Stage 7 is
the model writing, and it changes no number.

---

## What the model is allowed to do

It is asked one narrow question per candidate span, and the answer shape is
fixed by a JSON schema:

```
confirmed          boolean   does this span really contain this risk?
classification     enum      which rule, or "not_applicable"
one_way            boolean   does the obligation run only one way?
has_cap            boolean   does the clause state a limit?
extracted_values   4 numbers days / multiple / amount_cents / percent
confidence         enum      high | medium | low
```

That is the entire surface. Note what is absent: no score, no severity, no
band, no dollar figure it computed itself, no judgement about the lease as a
whole. The prompt says *"Report only what is written. Never compute or
estimate."*

**The model never sees the lease.** It receives a span plus at most 300
characters either side, in batches of eight. Nothing in the analysis pipeline
hands it the document, and a test asserts it by checking that no request body
contains the fixture text. (One tool does show the model a whole lease — the
gap finder described under *limits* below. It is development-only, a test
enforces that nothing a user can reach imports it, and its output never
touches a report.)

So the model cannot invent a finding, because findings come from the rule
table. It cannot invent a number, because exposure is computed from the
tenant's own rent and deposit. It cannot inflate a score, because it never
sees one. The worst it can do is confirm a clause it should have rejected, or
reject one it should have confirmed — and that is a bounded, measurable error
on a known list of candidates.

---

## The rule table is the product

64 rules, all active, across 13 categories and 3 severity tiers. 11 are
"nuclear" — clauses severe enough to set a floor under the whole score no
matter what else the lease says.

Each rule carries, as data:

- the patterns that propose it
- a plain-English note on what the risk actually is
- an exposure model (deposit / monthly rent / remaining term / fixed fee /
  uncapped / non-monetary)
- a severity override where the default does not fit
- a baseline likelihood
- an asymmetry multiplier for obligations that run one way
- **human-written prose**: a headline, a plain-English explanation, and why it
  matters
- a redline: what to ask for instead

There are 64 prose templates for 64 rules. Every finding can be rendered
without the model having written a word.

## The score is arithmetic

```
per finding:   normalized = 100 × (severity/5 × likelihood × asymmetry) / MAX_RAW
overall:       aggregate component, a nuclear floor, and a missing-clause
               component, combined per spec
bands:         0-30 standard · 31-55 negotiate · 56-75 significant · 76-100 lawyer
```

Severity comes from the exposure model and the tenant's own numbers.
Likelihood comes from the rule, adjusted by the model's stated confidence.
Asymmetry comes from the rule, raised when the model reports the obligation
runs one way with no cap.

The model's contribution is three inputs to a formula it never evaluates.

---

## The guardrails exist because the model is not trusted

Each of these is in the code because something went wrong without it.

**Determinism.** The spec requires the same document to produce a
byte-identical score. Measured on 2026-09-16, the live model gave different
confirm/reject answers across runs *at temperature 0* — 30 findings one run,
33 the next, on identical input. The answer was a content-addressed
classification cache: a clause the model has ruled on is never asked again, so
a re-upload reproduces the first answer exactly. Determinism is enforced by
the engine, not hoped for from the model.

**The leak guard.** The product describes what a clause costs; it does not
give legal advice. Every prose field the model returns is scanned for legal
conclusions — "illegal", "unenforceable", "void", "your rights", statute
citations. A hit sends that finding to its template prose. The model's writing
is checked before it is shown, every time, including when it is read back out
of the cache.

**Template fallback everywhere.** Model unreachable, response malformed twice,
batch truncated, guard tripped — every failure path lands on human-written
prose and a working report. There is no state in which a model problem
produces a broken page.

**Golden files.** Six fixtures, six golden reports, byte-compared on every
test run. They lock the pattern-only path: scoring, detection and rendering
with no model in the loop. Changing them requires a reviewed reason.

---

## The split: decisions are the product, prose is presentation

Classification runs as two passes, and the line between them is the point.

The **decision pass** runs for everyone. It settles which clauses are
findings, what they state, and therefore the score, the band and the counts.
It writes no prose — there is no free-text field in its schema, so it cannot
leak a legal conclusion.

The **prose pass** runs when a report is paid for. It writes the headline, the
explanation and the worst-case note for findings the decision pass already
confirmed. It is told the judgement is settled and not to revisit it.

Measured over a real corpus: output is 65% of what an analysis costs, and 75%
of that output is prose. So the expensive half of the bill is the half that
changes no number — which is exactly why it can wait until someone wants to
read it. A test asserts that paying changes the words and **no** number: same
score object, same finding ids, same normalized values.

---

## Where the code actually is

Of 7,355 lines of engine source, **1,205 are model-facing** — the prompts, the
schemas, the parsers, the batching, the cache and the leak guard. Sixteen
percent.

The other 84% is the rule table, the pattern matchers, text extraction and
normalisation, the exposure models, the scoring formula, the gates, the
redlines and the report assembly. That is the part a wrapper does not have.

607 tests run on every change: 366 in the engine, 241 in the API. The engine
suite runs entirely offline — `fetch` is trapped in one suite specifically to
prove no test can reach a real model.

---

## The honest limits

- **Recall is capped by the rule table.** The engine finds what it has a rule
  for. A hostile clause nobody has written a rule for is a clause it misses.
  There is a development-only tool that shows the model a whole lease and asks
  what the rules failed to catch; its output is a to-do list for the rule
  table, never something a user sees.
- **Precision depends on the patterns.** A loose pattern proposes junk
  candidates, and then both the model and the rule table are arguing about a
  blank form field. Known, tracked.
- **The model's judgement still matters.** Bounded is not zero. Swapping to a
  cheaper model was measured at 85% agreement with dropped nuclear findings,
  which is why it was not shipped. The engine constrains the blast radius; it
  does not remove the need to measure.
