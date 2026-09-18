/**
 * The front end is one static page. These tests check it is served where
 * the UX expects it and that the required copy is present.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createMockClassifier, DISCLAIMER , type AnalysisResult } from "@inspectmylease/engine";
import { PLANS, formatPrice } from "../../lib/pricing";
import { createApp, type AnalyzeEnvelope } from "../src/app";

/** These suites view as a paid tier, so the analysis is always the full shape. */
type PaidEnvelope = AnalyzeEnvelope & { analysis: AnalysisResult };
import { MemoryStore } from "../src/store";

const HTML = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
const SAMPLE = readFileSync(new URL("../../web/sample-report.json", import.meta.url), "utf8");
const HOSTILE = readFileSync(new URL("../../engine/test/fixtures/hostile-lease.txt", import.meta.url), "utf8");
const BASE = "http://test.local";

describe("serving the page", () => {
  const app = createApp({ store: new MemoryStore(), classifier: createMockClassifier(), html: HTML });

  it("GET / returns the page, with its indexing marker filled in", async () => {
    const res = await app.fetch(new Request(`${BASE}/`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const body = await res.text();
    // The marker and the note explaining it are both replaced, and neither
    // the marker nor the note reaches the visitor.
    expect(body).not.toContain("<!--head:indexing-->");
    expect(body).not.toContain("Replaced by the server");
    expect(body).toContain('rel="canonical"');
    // The price is written into the markup too, so it is readable before
    // any request could have carried it, and no token survives to the reader.
    expect(body).not.toContain("<!--pricing-->");
    expect(body).not.toContain("{{PRICE}}");
    expect(body).toContain(formatPrice());
    expect(body).toContain('<script id="pricing" type="application/json">');
    // Everything else is the file, byte for byte.
    const restored = body
      .replace(/<link rel="canonical"[^>]*>/, HTML.slice(HTML.indexOf("<!-- Replaced by the server per route"), HTML.indexOf("<!--head:indexing-->") + "<!--head:indexing-->".length))
      .replace(/<script id="pricing"[\s\S]*?<\/script>/, HTML.slice(HTML.indexOf("<!-- Replaced by the server with the price"), HTML.indexOf("<!--pricing-->") + "<!--pricing-->".length))
      .replaceAll(formatPrice(PLANS.unlimited.price_cents), "{{PRICE_UNLIMITED}}")
      .replaceAll(formatPrice(PLANS.trio.price_cents), "{{PRICE_TRIO}}")
      .replaceAll(formatPrice(PLANS.single.price_cents), "{{PRICE}}");
    expect(restored).toBe(HTML);
  });

  it("shows no price on the upload page, only that checking is free", async () => {
    const body = await (await app.fetch(new Request(`${BASE}/`))).text();
    const upload = body.slice(body.indexOf('id="upload"'), body.indexOf('id="progress"'));
    expect(upload).toMatch(/Checking your lease is free/);
    expect(upload).toMatch(/If we find nothing serious, the whole report is free too/);
    // What it costs belongs on the report, once there is something to price.
    for (const plan of Object.values(PLANS)) expect(upload, plan.id).not.toContain(formatPrice(plan.price_cents));
    expect(upload).not.toMatch(/\$\d/);
    expect(upload).not.toMatch(/subscription|a month/i);
  });

  it("serves the sample report, and the page for it, only when one was built", async () => {
    const withSample = createApp({ store: new MemoryStore(), classifier: null, html: HTML, sampleReport: SAMPLE });
    const page = await withSample.fetch(new Request(`${BASE}/sample`));
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    // It is indexable: it contains nobody's lease.
    expect(page.headers.get("x-robots-tag")).toBeNull();
    expect(await page.text()).toContain('rel="canonical"');

    const jsonRes = await withSample.fetch(new Request(`${BASE}/sample-report.json`));
    expect(jsonRes.status).toBe(200);
    const sample = (await jsonRes.json()) as AnalysisResult;
    // A real generated report, not a mockup: full flags with real prose.
    expect(sample.flags.length).toBeGreaterThan(3);
    expect(sample.flags[0]!.plain_english.length).toBeGreaterThan(20);
    expect(sample.score.overall).toBeGreaterThan(0);
    expect(sample.disclaimer).toBe(DISCLAIMER);

    // Without one built, the route is absent rather than empty.
    expect((await app.fetch(new Request(`${BASE}/sample`))).status).toBe(404);
    expect((await app.fetch(new Request(`${BASE}/sample-report.json`))).status).toBe(404);
  });

  it("GET /r/{id} returns the page to a browser and JSON to an API client", async () => {
    const created = (await (await app.fetch(new Request(`${BASE}/api/analyze`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: HOSTILE, context: {} }) }), { ip: "5.5.5.5" })).json()) as PaidEnvelope;
    const id = created.analysis.analysis_id;
    const browser = await app.fetch(new Request(`${BASE}/r/${id}`, { headers: { accept: "text/html,application/xhtml+xml" } }));
    expect(browser.headers.get("content-type")).toContain("text/html");
    const api = await app.fetch(new Request(`${BASE}/r/${id}`, { headers: { accept: "application/json" } }));
    expect(api.headers.get("content-type")).toContain("application/json");
    const bare = await app.fetch(new Request(`${BASE}/r/${id}`));
    expect(bare.headers.get("content-type")).toContain("application/json");
    // The alias the page fetches is always JSON, even from a browser.
    const alias = await app.fetch(new Request(`${BASE}/api/analyze/${id}`, { headers: { accept: "text/html" } }));
    expect(alias.headers.get("content-type")).toContain("application/json");
  });

  it("an API-only app without html serves nothing at /", async () => {
    const bare = createApp({ store: new MemoryStore(), classifier: null });
    expect((await bare.fetch(new Request(`${BASE}/`))).status).toBe(404);
  });
});

describe("the page copy follows the UX brief", () => {
  it("has the drop zone, the deletion statement, the disclaimer, the steps, the disclosure, and the buttons", () => {
    expect(HTML).toContain("Drop your lease here");
    expect(HTML).toContain("PDF, Word, or paste the text.");
    // What it says about storage is what actually happens: the uploaded
    // file is discarded, the report is kept, and the report quotes the
    // lease. No promise the product cannot keep.
    expect(HTML).toMatch(/We don't keep the file you upload/);
    expect(HTML).toMatch(/Your report is saved so you can come back to it/);
    expect(HTML).toMatch(/quotes the clauses we flagged/);
    expect(HTML).not.toMatch(/never keep a copy|deleted the moment/);
    expect(HTML).toContain("See the exact wording");
    expect(HTML).toContain("Print this");
    expect(HTML).toContain("Email this");
    // Within the report, the buttons sit after the findings and the
    // purchase, not between the score and them.
    const results = HTML.slice(HTML.indexOf('<section id="results"'), HTML.indexOf("<script>"));
    expect(results.length).toBeGreaterThan(500);
    expect(results.indexOf('class="actions"')).toBeGreaterThan(results.indexOf('id="buy"'));
    expect(results.indexOf('class="actions"')).toBeGreaterThan(results.indexOf('id="flags"'));
    // And the score, the counts and the price all come before them.
    expect(results.indexOf('id="tally"')).toBeLessThan(results.indexOf('id="buy"'));
    expect(results.indexOf('id="meter"')).toBeLessThan(results.indexOf('id="tally"'));
    for (const step of ["extracting", "scanning", "classifying", "scoring"]) expect(HTML).toContain(`data-step="${step}"`);
    // The check button comes after the optional questions, so they are
    // answered before it is pressed rather than after.
    expect(HTML.indexOf('id="analyze-text"')).toBeGreaterThan(HTML.indexOf('class="context"'));
    expect(HTML).toContain('function openPaste() { show("paste"); show("submit-row");');
    // Choosing a file stages it. Nothing is sent until the button under the
    // questions is pressed, so picking a file does not skip them.
    expect(HTML).toContain('$("file").addEventListener("change", function () { stageFile(this.files && this.files[0]);');
    expect(HTML).toContain("if (f) stageFile(f);");
    expect(HTML).toContain('$("analyze-text").addEventListener("click", submitPending);');
    expect(HTML).not.toContain("if (f) submitFile(f);");
    // And the reader can see which file is waiting, and swap it.
    expect(HTML).toContain('id="chosen-name"');
    expect(HTML).toContain("Choose a different file");
    // The disclaimer text comes from the API response (analysis.disclaimer)
    // and sits above the meter. It is one line that opens, because the full
    // four lines of small print used to push the score off the screen.
    expect(HTML.indexOf('id="disclaimer"')).toBeLessThan(HTML.indexOf('id="meter"'));
    expect(HTML).toContain("<summary>This is information, not legal advice.</summary>");
    expect(HTML).toContain('$("disclaimer-text").textContent = analysis.disclaimer;');
    expect(HTML.indexOf('id="kind-warning"')).toBeLessThan(HTML.indexOf('id="meter"'));
    expect(HTML).toContain("lease_kind_warning");
    expect(HTML.indexOf('id="banner"')).toBeLessThan(HTML.indexOf('id="meter"'));
    expect(DISCLAIMER).toContain("not legal advice");
  });

  it("shows a gated reader how many findings there are and how bad, and no finding", () => {
    const fn = HTML.slice(HTML.indexOf("function renderTally("), HTML.indexOf("function renderBuy("));
    expect(fn).toContain("counts[level]");
    // Nothing that identifies a clause can reach the free view.
    for (const field of ["headline", "teaser", "category", "plain_english", "why_it_matters", "excerpt", "redline", "deviation", "exposure"]) {
      expect(fn, field).not.toContain(field);
    }
    // Each severity carries its colour.
    for (const level of ["nuclear", "serious", "worth-fixing", "minor"]) {
      expect(HTML, level).toContain(`.tally li.${level} .swatch`);
    }
  });

  it("warns about a dangerous clause without naming one when the reader has not paid", () => {
    const fn = HTML.slice(HTML.indexOf("// The banner warns that something"), HTML.indexOf('$("meter").className'));
    // The count comes from the tally; the headline list only exists for a
    // reader who already has the findings.
    expect(fn).toContain("var nuclearHeadlines = gated ? []");
    expect(fn).toContain("analysis.level_counts && analysis.level_counts.nuclear");
    expect(fn).toContain("if (nuclearHeadlines.length) {");
  });

  it("counts problems in the headline number and reports what was checked separately", () => {
    // The reassuring number never softens the alarming one by sharing a sentence with it.
    expect(HTML).toContain('return "We found " + n + " things worth your attention.";');
    // The count is the section heading; a separate "What we found" above it
    // said the same thing twice and cost a line of the first screen.
    expect(HTML).toContain('<h2 class="count-line" id="results-title"></h2>');
    expect(HTML).toContain('"We checked this lease against " + n + " kinds of clause');
    expect(HTML).toContain('$("checks-line")');
    expect(HTML).toContain('$("results-title").textContent = found === 0');
  });

  it("never names a finding in the emailed summary of a gated result", () => {
    expect(HTML).toContain("var headlines = gated ? [] : groups.map(");
  });

  it("offers the purchase on a gated result and never on a clean one", () => {
    const fn = HTML.slice(HTML.indexOf("if (gated) {"), HTML.indexOf("// The absolute link comes from the server"));
    expect(fn).toContain("renderTally(analysis.level_counts)");
    expect(fn).toContain("renderBuy(true, meta)");
    expect(fn).toContain("renderBuy(false, meta)");
    // The reassuring screen is only for a lease with nothing at all in it.
    expect(fn).toContain("renderClean(groups.length === 0)");
    expect(fn).toContain("renderClean(false)");
  });

  it("names what was checked on a lease that came back empty", () => {
    expect(HTML).toContain("Here is what we looked for");
    expect(HTML).toContain('list.appendChild(el("li", { text: CATEGORY_LABEL[k] }));');
    // Nothing is sold on that screen.
    const clean = HTML.slice(HTML.indexOf('id="clean"'), HTML.indexOf('id="buy"'));
    expect(clean).not.toContain("{{PRICE}}");
    expect(clean).not.toContain("Unlock");
  });

  it("pays through the hosted Stripe page, handling nothing about the card itself", () => {
    const fn = HTML.slice(HTML.indexOf("function startCheckout("), HTML.indexOf("// Coming back from Stripe."));
    expect(fn).toContain('fetch("/api/checkout"');
    expect(fn).toContain("analysis_id: id, plan: plan");
    expect(fn).toContain("location.href = r.j.url");
    // The page never touches a card, an amount, or a Stripe key.
    for (const forbidden of ["card", "cvc", "pk_live", "pk_test", "amount", "Stripe("]) {
      expect(fn, forbidden).not.toContain(forbidden);
    }
    // A failure says nothing was charged, rather than leaving it ambiguous.
    expect(fn).toContain("Nothing was charged");
  });

  it("shows the three plans from what the server sent, writing no price of its own", () => {
    const fn = HTML.slice(HTML.indexOf("function renderBuy("), HTML.indexOf("// The list of what we look for"));
    expect(fn).toContain("(meta && meta.plans) || []");
    expect(fn).toContain("money(p.price_cents, p.currency)");
    expect(fn).toContain("p.name");
    expect(fn).toContain("p.blurb");
    // No price, plan name or interval is written into the page.
    for (const literal of ["7.99", "14.99", "24.99", "799", "1499", "2499", "Three reports", "A month of reports"]) {
      expect(HTML.slice(HTML.indexOf("<script>")), literal).not.toContain(literal);
    }
  });

  it("offers to spend a report already bought instead of buying another", () => {
    const fn = HTML.slice(HTML.indexOf('$("use-credit").addEventListener'), HTML.indexOf("// Coming back from Stripe."));
    expect(fn).toContain('fetch("/api/unlock"');
    expect(fn).toContain("Nothing was used up.");
    // Only shown when there is something to spend.
    expect(HTML).toContain('$("have").hidden = left <= 0;');
  });

  it("waits for the webhook after returning from Stripe, rather than trusting the redirect", () => {
    // The return URL unlocks nothing by itself; the page asks the server.
    expect(HTML).toContain('var returningFromStripe = /[?&]paid=1(&|$)/.test(location.search);');
    expect(HTML).toContain("if (opts.afterPayment && r.j.analysis.gated === true) waitForPayment(id);");
    const fn = HTML.slice(HTML.indexOf("function waitForPayment("), HTML.indexOf("var saved = /^"));
    expect(fn.length).toBeGreaterThan(200);
    expect(fn).toContain('fetch("/api/entitlement/"');
    expect(fn).toContain('cache: "no-store"');
    expect(fn).toContain("loadSaved(id)");
    // It gives up waiting without ever claiming the payment failed.
    expect(fn).toContain("Your payment is safe.");
    expect(fn).not.toMatch(/payment failed|didn't go through|unsuccessful/i);
  });

  it("tells the reader what is happening while the webhook is in flight", () => {
    const panel = HTML.slice(HTML.indexOf('id="waiting"'), HTML.indexOf('id="waiting"') + 600);
    expect(panel).toContain("Unlocking your report");
    expect(panel).toContain('aria-live="polite"');
  });

  it("shows one card per kind of problem, not one per clause", () => {
    expect(HTML).toContain("function groupFlags(");
    // The list, the banner, and the email all read from the grouped view.
    expect(HTML).toContain("groups.forEach(function (g) { flags.appendChild(renderFlag(g)); });");
    expect(HTML).toContain("var groups = gated ? [] : groupFlags(analysis.flags);");
    expect(HTML).toContain("groups.filter(function (g) { return g.primary.nuclear; })");
    expect(HTML).toContain("headlines.slice(0, 3)");
    // Repeats are surfaced, not hidden.
    expect(HTML).toContain("In \" + totalPlacesLabel(others.length + 1)");
    expect(HTML).toContain('return n + " places in the lease";');
    expect(HTML).toContain("The lease says something similar in ");
  });

  it("offers a way in from the top right, and nothing else lives up there", () => {
    const header = HTML.slice(HTML.indexOf('<header class="intro">'), HTML.indexOf("</header>"));
    expect(header).toContain('id="corner-link"');
    expect(header).toMatch(/Log in or create an account/);
    // One link, not a nav bar: nothing else in the corner.
    expect(header.match(/<a\b/g) ?? []).toHaveLength(1);
    expect(HTML).not.toMatch(/<nav\b/i);
    // Signed in, the same corner becomes the way to the list.
    expect(HTML).toContain('link.textContent = isSignedIn ? "Your reports" : "Log in or create an account";');
  });

  it("takes an email and a password in both places that ask", () => {
    for (const form of ["signin-form", "keep-form"]) {
      const block = HTML.slice(HTML.indexOf(`id="${form}"`), HTML.indexOf(`id="${form}"`) + 900);
      expect(block, form).toContain('type="email"');
      expect(block, form).toContain('type="password"');
      // Passwords are never sent to the browser's saved-password store as
      // the wrong kind, which is how a login box silently overwrites one.
      expect(block, form).toMatch(/autocomplete="(new|current)-password"/);
    }
    // The report being read comes with them either way.
    expect(HTML).toContain("if (currentAnalysisId) body.claim_analysis_id = currentAnalysisId;");
  });

  it("is the ordinary sign-in card: password reveal, forgot link, a divider and Google", () => {
    const card = HTML.slice(HTML.indexOf('<section class="signin"'), HTML.indexOf("<!-- ===================== Upload"));
    expect(card).toContain('id="reveal"');
    expect(card).toContain('aria-pressed="false"');
    expect(card).toContain('id="forgot"');
    expect(card).toContain('class="or-divider"');
    expect(card).toContain("Continue with Google");
    expect(card).toContain("Don't have an account?");
    // Labels sit above the fields, not inside them as placeholders, so they
    // survive the first keystroke.
    expect(card).toMatch(/<label for="signin-email">Email<\/label>/);
    expect(card).toMatch(/<label for="signin-password">Password<\/label>/);
    // The width rule cannot be keyed to the input type, or revealing the
    // password drops it.
    expect(HTML).not.toMatch(/\.signin input\[type=/);
  });

  it("says Google is not connected rather than failing silently", () => {
    const fn = HTML.slice(HTML.indexOf('$("google").addEventListener'), HTML.indexOf('$("google").addEventListener') + 600);
    expect(fn).toMatch(/isn't switched on yet/);
    // No half-built OAuth redirect behind the button.
    expect(fn).not.toContain("location.href");
  });

  it("offers the same box for logging in and for signing up", () => {
    expect(HTML).toContain('fetch(creating ? "/api/auth/signup" : "/api/auth/login"');
    expect(HTML).toContain('$("signin-submit").textContent = makeAccount ? "Create my account" : "Log in";');
    // And a way back in for anyone who forgets, which is the emailed link.
    expect(HTML).toContain('id="forgot"');
    expect(HTML).toContain("Forgotten your password?");
    expect(HTML).toContain('fetch("/api/auth/request"');
  });

  it("offers to save a report that has just been paid for", () => {
    const fn = HTML.slice(HTML.indexOf("function renderKeep("), HTML.indexOf("function whenLabel("));
    expect(fn).toContain("Save this report to your account");
    expect(fn).toContain("Save it to my account");
    // Nothing to offer someone who already has an account.
    expect(fn).toContain("if (opts.sample || (meta && meta.signed_in)) { keep.hidden = true; return; }");
  });

  it("shows past reports as dates and scores, never as lease text", () => {
    const fn = HTML.slice(HTML.indexOf("function loadAccount("), HTML.indexOf('$("signout")'));
    expect(fn).toContain('fetch("/api/account"');
    expect(fn).toContain('href: "/r/" + a.analysis_id');
    expect(fn).toContain("finding_count");
    // A summary row carries nothing from inside the lease.
    for (const field of ["excerpt", "plain_english", "headline", "teaser", "why_it_matters"]) {
      expect(fn, field).not.toContain(field);
    }
  });

  it("never puts a password anywhere but a password field", () => {
    // It is never in a URL, never logged, and never sent anywhere but the
    // two routes that check it.
    const script = HTML.slice(HTML.indexOf("<script>"));
    expect(script).not.toMatch(/password=/);
    expect(script).not.toMatch(/console\.log[^)]*password/i);
    const posts = script.match(/fetch\((?:"|')\/api\/auth\/[a-z]+/g) ?? [];
    for (const call of posts) expect(["signup", "login", "request", "signout", "password"].some((r) => call.endsWith(r))).toBe(true);
    // And the field is cleared once it has been used.
    expect(script).toContain('$("signin-password").value = "";');
  });

  it("explains a dead sign-in link instead of failing silently", () => {
    expect(HTML).toContain("That sign-in link has already been used, or it expired.");
    expect(HTML).toContain('var signin = /[?&]signin=(expired|invalid)(&|$)/.exec(location.search);');
  });

  it("has an orb that runs only while the check is running, and holds still when motion is reduced", () => {
    expect(HTML).toContain('<canvas id="orb"');
    expect(HTML).toContain('aria-hidden="true"'); // the named steps carry the meaning
    expect(HTML).toContain('if (id === "progress") orb.start(); else orb.stop();');
    expect(HTML).toContain('prefers-reduced-motion: reduce');
    expect(HTML).toContain("orb.setEnergy(step)");
    // The orb sits above the steps, which the brief asked for instead of a spinner.
    expect(HTML.indexOf('id="orb"')).toBeLessThan(HTML.indexOf('class="steps"'));
    expect(HTML).not.toMatch(/thinking-orbs|require\(|from "react"/);
  });

  it("has a real next step for a scanned PDF", () => {
    expect(HTML).toContain("scanned_pdf");
    expect(HTML).toMatch(/Ask your landlord to email you the original file/);
    expect(HTML).toMatch(/paste the text instead/i);
  });

  it("uses no legal jargon in category labels", () => {
    const labels = /var CATEGORY_LABEL = \{([\s\S]*?)\};/.exec(HTML)![1]!;
    expect(labels).toContain("Who pays if someone sues");
    for (const jargon of ["Indemnity", "Indemnification", "Arbitration", "Habitability", "Liability", "Subrogation", "Waiver", "Estoppel", "Acceleration"]) {
      expect(labels.includes(jargon), `label uses "${jargon}"`).toBe(false);
    }
  });

  it("has no navigation and no settings, only the one link in the corner", () => {
    expect(HTML).not.toMatch(/<nav\b/i);
    // No settings or profile screen. Checked as routes and sections rather
    // than as words, because the page is allowed to say it has no profile.
    for (const name of ["settings", "profile", "preferences", "account-settings"]) {
      expect(HTML, name).not.toMatch(new RegExp(`(href|id)=["']/?${name}["']`, "i"));
    }
    // Logging in lives in the corner panel and in the block at the bottom
    // of a report. It is not navigation, and there is still no settings page.
    expect(HTML).toContain('id="corner-link"');
  });
});
