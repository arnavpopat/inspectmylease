/**
 * app.ts — HTTP surface over @inspectmylease/engine, as Web-standard
 * `(Request) => Response` handlers so it can be mounted in any host
 * (Node via ./server.ts, or a Next.js route handler later).
 *
 *   POST /api/analyze        multipart/form-data or application/json → { analysis, meta }
 *                            Accept: text/event-stream (or ?stream=1) → SSE progress + result
 *   GET  /r/{analysis_id}    the stored AnalysisResult, no session, immutable
 *   GET  /api/analyze/{id}   alias of the above
 *   GET  /healthz
 *
 * The uploaded document lives only in memory for the duration of
 * extraction. It is never written anywhere and its buffer is zeroed the
 * moment extraction returns; `meta.source_document_retained` says so.
 */

import {
  CHECKS_RUN,
  ExtractionError,
  MAX_BYTES,
  applyProse,
  discardSource,
  gateResult,
  isGated,
  isPurchasable,
  isUnreliableEmptyResult,
  runAnalysis,
  writeProseForFlags,
  type AnalysisResult,
  type GatedResult,
  type ClassificationCache,
  type Classifier,
  type Prose,
  type ViewerTier,
  type ExtractInput,
  type IdSource,
  type LeaseContext,
  type LeaseType,
  type ProgressStep,
} from "@inspectmylease/engine";
import { absoluteUrl } from "../../lib/origin";
import {
  DEFAULT_PLAN,
  PLANS,
  PLAN_ORDER,
  REPORT_CURRENCY,
  REPORT_PRICE_CENTS,
  UNLOCK_BULLETS,
  creditsFor,
  formatPrice,
  isPlanId,
  type PlanId,
} from "../../lib/pricing";
import { NOINDEX_DIRECTIVE, canonicalTag, isNoIndexPath, noIndexTag, robotsTxt, sitemapXml } from "../../lib/routes";
import {
  LINK_TTL_MS,
  SESSION_TTL_MS,
  clearedSessionCookie,
  createConsoleMailer,
  hashToken,
  looksLikeEmail,
  magicLink,
  newToken,
  normalizeEmail,
  readSessionCookie,
  sessionCookie,
  signInEmail,
  type AuthStore,
  type Mailer,
  type User,
} from "./auth";
import { cancelUrl, successUrl, type CheckoutClient, type CheckoutEvent } from "./checkout";
import { scryptPasswordAuth, type PasswordAuth } from "./password";
import { isActiveSubscription, type EntitlementStore } from "./entitlements";
import { NO_TRUSTED_PROXIES, SlidingWindowLimiter, clientIp, rateLimitKey, type RateLimitConfig, type RateLimiter } from "./ratelimit";
import { ACCOUNT_LIST_LIMIT, DEFAULT_TIER, type AnalysisStore } from "./store";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface AppDeps {
  store: AnalysisStore;
  /** Null runs the engine pattern-only (no model calls). */
  classifier: Classifier | null;
  /**
   * Stores each classification so re-analysing the same clause reuses the
   * first decision (SCHEMA.md §0.2). Without it, scores drift between runs.
   */
  classificationCache?: ClassificationCache;
  /** Namespace for decision cache keys; pins the model and prompt version. */
  cacheNamespace?: string;
  /**
   * Where model prose is kept, written on the first paid view of a report
   * and reused on every later one. Absent means reports read in the rules'
   * own words and nothing is ever generated.
   */
  proseCache?: ClassificationCache<Prose>;
  /** Namespace for prose cache keys; pins the model and the prose prompt. */
  proseCacheNamespace?: string;
  rateLimit?: RateLimitConfig;
  /**
   * Where request counts are kept. Defaults to an in-process window, which
   * counts correctly only while there is exactly one process. Anything
   * running more than one instance must pass a shared limiter, or the limit
   * silently stops existing. See ratelimit-postgres.ts.
   */
  limiter?: RateLimiter;
  /**
   * How many proxies of ours stand in front of this process, and therefore
   * how much of `X-Forwarded-For` is ours rather than the caller's. 0, the
   * default, ignores the header entirely. See ratelimit.ts.
   */
  trustedProxyHops?: number;
  now?: () => number;
  ids?: IdSource;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
  /** The viewer gate. Defaults to the engine's `gateResult`; injectable so tests can prove every route passes through it. */
  gate?: typeof gateResult;
  /**
   * How a request maps to a viewer tier, for anything entitlement does not
   * already settle. A paid entitlement always wins, so this is the floor
   * rather than the answer. There is no auth, so the default is "anon".
   */
  tierFor?: (request: Request, analysisId: string) => ViewerTier;
  /**
   * Who has paid for which report. Absent means nothing is ever unlocked and
   * the checkout and webhook routes are not served.
   */
  entitlements?: EntitlementStore;
  /**
   * The Stripe boundary. Absent means checkout is not configured: the price
   * still shows, but a checkout request is refused rather than half-started.
   */
  checkout?: CheckoutClient;
  /**
   * Accounts, sign-in links and sessions. Absent means signing in is not
   * offered at all; every report still works, because nothing about reading
   * one depends on having an account.
   */
  auth?: AuthStore;
  /**
   * How passwords are checked and stored. Defaults to hashing them here with
   * scrypt. Absent means this site does not do passwords at all: signing up
   * and logging in with one are refused, and emailed links carry every
   * sign-in. That is the shape this takes once Supabase Auth owns passwords.
   */
  passwords?: PasswordAuth | null;
  /** How the sign-in link is delivered. Defaults to printing it to the log. */
  mailer?: Mailer;
  /** The single-page front end. Served at "/" and, for browsers, at "/r/{id}". Absent in API-only deployments. */
  html?: string;
  /**
   * A real report, generated by `engine/scripts/build-sample-report.ts` and
   * masked, served at /sample-report.json. It is what someone who has not
   * paid can look at before deciding to. Absent means the /sample page is
   * not served at all, rather than served empty.
   */
  sampleReport?: string;
}

export interface RequestInfo {
  /** Socket address, used when no proxy header is present. */
  ip?: string;
  /**
   * Who the host has already established is making this request.
   *
   * The app cannot ask Clerk itself: `auth()` needs Next's request context,
   * and this module deliberately knows nothing about a framework. So the
   * route handler verifies the session and passes the answer down.
   *
   * This is trusted absolutely. It must only ever be set by our own server
   * code after verifying a session — never from a header, a cookie read here,
   * or anything else a caller can write.
   */
  user?: { user_id: string; email: string };
}

export interface ResponseMeta {
  source_document_retained: false;
  /** When the uploaded bytes were zeroed, or null for a retrieval. */
  source_discarded_at: string | null;
  classification_mode: "llm" | "pattern_only" | null;
  /** Path on this site, for navigation and the Location header. */
  result_url: string;
  /**
   * The same result as an absolute link, for anywhere it leaves the page:
   * the permalink shown to the reader, the emailed summary, and later the
   * report email itself. Built from lib/origin, never from the browser.
   */
  share_url: string;
  /**
   * Whether there is anything to sell for this result. False for a clean
   * lease, which is free in full, and false for a document we could not
   * read. A checkout session must never be created when this is false.
   */
  purchasable: boolean;
  /** The one-time price of this report alone, so no page hardcodes it. */
  price_cents: number;
  currency: string;
  /** Every way to pay, so the page never writes a price or a name down. */
  plans: readonly PlanShown[];
  /** How many reports the signed-in reader has already bought and not spent. */
  reports_left: number;
  /** Whether this request carried a live session, so the page knows what to offer. */
  signed_in: boolean;
}

/** One plan, as the page shows it. */
export interface PlanShown {
  id: PlanId;
  name: string;
  price_cents: number;
  currency: string;
  blurb: string;
  recurring: boolean;
  needs_account: boolean;
}

export interface AnalyzeEnvelope {
  /**
   * The full result, or the reduced anonymous shape. `analysis.gated` marks
   * which one, so a client never has to guess.
   */
  analysis: GatedResult;
  meta: ResponseMeta;
}

export interface ApiError {
  error: { code: string; message: string; hint?: string; errors?: string[]; detail?: string };
}

export const DEFAULT_RATE_LIMIT: RateLimitConfig = { max: 10, windowMs: 10 * 60_000 };
const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...headers } });
}

/**
 * A redirect to a path on this site.
 *
 * Relative on purpose: the browser resolves it against wherever it already
 * is, so this never writes down a host, and a sign-in on a preview
 * deployment cannot bounce someone to production.
 */
function redirect(path: string, headers: Record<string, string>): Response {
  return new Response(null, { status: 303, headers: { location: path, "cache-control": "no-store", ...headers } });
}


function fail(status: number, code: string, message: string, extra: { hint?: string; errors?: string[]; detail?: string } = {}, headers: Record<string, string> = {}): Response {
  const error: ApiError["error"] = { code, message };
  if (extra.hint !== undefined) error.hint = extra.hint;
  if (extra.errors !== undefined) error.errors = extra.errors;
  return json({ error } satisfies ApiError, status, headers);
}

class RequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly hint?: string, readonly errors?: string[]) {
    super(message);
  }
  toResponse(): Response {
    const extra: { hint?: string; errors?: string[] } = {};
    if (this.hint !== undefined) extra.hint = this.hint;
    if (this.errors !== undefined) extra.errors = this.errors;
    return fail(this.status, this.code, this.message, extra);
  }
}

// ---------------------------------------------------------------------------
// Context parsing
// ---------------------------------------------------------------------------

const LEASE_TYPES: readonly LeaseType[] = ["direct", "sublease", "roommate", "commercial", "unknown"];

function intOrNull(v: unknown, name: string, errors: string[]): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0) {
    errors.push(`${name} must be a non-negative integer or null`);
    return null;
  }
  return n;
}

function boolOrNull(v: unknown, name: string, errors: string[]): boolean | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "boolean") return v;
  if (v === "true") return true;
  if (v === "false") return false;
  errors.push(`${name} must be true, false, or null`);
  return null;
}

/** Validate a partial context from the client into a full LeaseContext. */
export function parseContext(raw: unknown): { context: LeaseContext; errors: string[] } {
  const errors: string[] = [];
  const o: Record<string, unknown> = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  if (raw !== undefined && raw !== null && typeof raw !== "object") errors.push("context must be an object");

  let state: string | null = null;
  if (typeof o["state"] === "string" && o["state"].trim() !== "") {
    const s = o["state"].trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(s)) state = s;
    else errors.push("state must be a 2-letter USPS code");
  }
  const city = typeof o["city"] === "string" && o["city"].trim() !== "" ? o["city"].trim().slice(0, 100) : null;

  let lease_type: LeaseType = "unknown";
  if (o["lease_type"] !== undefined && o["lease_type"] !== null && o["lease_type"] !== "") {
    if (LEASE_TYPES.includes(o["lease_type"] as LeaseType)) lease_type = o["lease_type"] as LeaseType;
    else errors.push(`lease_type must be one of ${LEASE_TYPES.join(", ")}`);
  }

  let move_in_date: string | null = null;
  if (typeof o["move_in_date"] === "string" && o["move_in_date"] !== "") {
    if (/^\d{4}-\d{2}-\d{2}$/.test(o["move_in_date"])) move_in_date = o["move_in_date"];
    else errors.push("move_in_date must be YYYY-MM-DD");
  }

  return {
    context: {
      state,
      city,
      lease_type,
      monthly_rent_cents: intOrNull(o["monthly_rent_cents"], "monthly_rent_cents", errors),
      deposit_cents: intOrNull(o["deposit_cents"], "deposit_cents", errors),
      term_months: intOrNull(o["term_months"], "term_months", errors),
      tenant_count: intOrNull(o["tenant_count"], "tenant_count", errors),
      already_signed: boolOrNull(o["already_signed"], "already_signed", errors),
      move_in_date,
    },
    errors,
  };
}

// ---------------------------------------------------------------------------
// Body parsing
// ---------------------------------------------------------------------------

interface ParsedBody {
  source: ExtractInput;
  context: LeaseContext;
  master_lease_attached: boolean;
  /** The uploaded bytes, to be zeroed after extraction; null for pasted text. */
  bytes: Uint8Array | null;
}

async function parseBody(request: Request): Promise<ParsedBody> {
  const contentType = request.headers.get("content-type") ?? "";
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_BYTES * 1.4) {
    throw new RequestError(413, "file_too_large", `This upload is larger than ${Math.round(MAX_BYTES / 1024 / 1024)} MB.`, "Export a smaller PDF, or paste the lease text instead.");
  }

  let rawContext: unknown = {};
  let masterRaw: unknown = false;
  let source: ExtractInput | null = null;
  let bytes: Uint8Array | null = null;

  if (contentType.startsWith("multipart/form-data")) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      throw new RequestError(400, "invalid_request", "The multipart body could not be parsed.");
    }
    const file = form.get("file");
    const text = form.get("text");
    const ctx = form.get("context");
    masterRaw = form.get("master_lease_attached") ?? false;
    if (typeof ctx === "string" && ctx.trim() !== "") {
      try {
        rawContext = JSON.parse(ctx);
      } catch {
        throw new RequestError(400, "invalid_request", "The context field must be a JSON object.");
      }
    }
    if (file instanceof File) {
      bytes = new Uint8Array(await file.arrayBuffer());
      source = { kind: "auto", bytes, filename: file.name };
    } else if (typeof text === "string") {
      source = { kind: "text", text };
    }
  } else if (contentType.startsWith("application/json")) {
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = await request.json();
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not an object");
      body = parsed as Record<string, unknown>;
    } catch {
      throw new RequestError(400, "invalid_request", "The request body must be a JSON object.");
    }
    rawContext = body["context"] ?? {};
    masterRaw = body["master_lease_attached"] ?? false;
    if (typeof body["text"] === "string") {
      source = { kind: "text", text: body["text"] };
    } else if (typeof body["file_base64"] === "string") {
      try {
        bytes = new Uint8Array(Buffer.from(body["file_base64"], "base64"));
      } catch {
        throw new RequestError(400, "invalid_request", "file_base64 is not valid base64.");
      }
      const filename = typeof body["filename"] === "string" ? body["filename"] : undefined;
      source = filename !== undefined ? { kind: "auto", bytes, filename } : { kind: "auto", bytes };
    }
  } else {
    throw new RequestError(415, "unsupported_media_type", "Send multipart/form-data with a file, or application/json with text or file_base64.");
  }

  if (source === null) {
    throw new RequestError(400, "invalid_request", "Provide a lease as a file upload, pasted text, or file_base64.");
  }
  const { context, errors } = parseContext(rawContext);
  const masterErrors: string[] = [];
  const master = boolOrNull(masterRaw, "master_lease_attached", masterErrors) ?? false;
  const all = [...errors, ...masterErrors];
  if (all.length > 0) throw new RequestError(400, "invalid_request", "Some fields are invalid.", undefined, all);
  if (context.lease_type === "commercial") {
    throw new RequestError(422, "unsupported_lease_type", "Commercial leases aren't supported yet.", "This tool describes residential lease norms, which do not apply to commercial leases.");
  }
  return { source, context, master_lease_attached: master, bytes };
}

// ---------------------------------------------------------------------------
// SSE
// ---------------------------------------------------------------------------

function sseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function wantsStream(request: Request, url: URL): boolean {
  return (request.headers.get("accept") ?? "").includes("text/event-stream") || url.searchParams.get("stream") === "1";
}

// ---------------------------------------------------------------------------
// The app
// ---------------------------------------------------------------------------

export function createApp(deps: AppDeps): { fetch(request: Request, info?: RequestInfo): Promise<Response> } {
  const now = deps.now ?? Date.now;
  // In-process by default, which is right for one node and wrong for many.
  // A deployment with more than one instance passes a shared limiter here.
  const limiter: RateLimiter = deps.limiter ?? new SlidingWindowLimiter(deps.rateLimit ?? DEFAULT_RATE_LIMIT, now);
  const trustedProxyHops = deps.trustedProxyHops ?? NO_TRUSTED_PROXIES;
  /** The caller's address, as far as the deployment lets us believe one. */
  const callerIp = (request: Request, info: RequestInfo): string => clientIp(request, info.ip, trustedProxyHops);
  const log = deps.log ?? (() => {});
  const gate = deps.gate ?? gateResult;
  const tierFor = deps.tierFor ?? ((): ViewerTier => "anon");
  const passwords = deps.passwords === undefined ? scryptPasswordAuth() : deps.passwords;

  /** The one answer for every password route when we no longer do passwords. */
  const noPasswords = (): Response =>
    fail(503, "passwords_unavailable", "This site doesn't use passwords.", { hint: "Ask for an emailed sign-in link instead." });

  /**
   * The tier for one report.
   *
   * A paid entitlement decides it, whoever is asking and from wherever: the
   * report is unlocked for anyone holding the link, because there are no
   * accounts and the link is the receipt.
   */
  async function resolveTier(request: Request, result: AnalysisResult, info: RequestInfo = {}): Promise<ViewerTier> {
    const analysisId = result.analysis_id;
    if (deps.entitlements !== undefined && (await deps.entitlements.isPaid(analysisId))) return "paid";

    // A subscriber opening a report unlocks it, without being asked to
    // press anything: that is what a month of unlimited reports means. The
    // unlock is written down permanently, so the report stays theirs after
    // the subscription ends. What lapses is unlocking more, not what they
    // already read.
    if (deps.entitlements !== undefined && isPurchasable(result)) {
      const user = await currentUser(request, info);
      if (user !== null) {
        const at = new Date(now()).toISOString();
        if (isActiveSubscription(await deps.entitlements.subscription(user.user_id), at)) {
          await grantReport(analysisId, { session_id: "subscription", amount_cents: 0, currency: REPORT_CURRENCY }, at);
          if (deps.store.attachUser !== undefined) await deps.store.attachUser(analysisId, user.user_id);
          return "paid";
        }
      }
    }
    return tierFor(request, analysisId);
  }
  const resultUrl = (id: string): string => `/r/${id}`;

  /**
   * The only place an AnalysisResult is put into a response. Every route
   * that returns one builds its envelope here, so the gate cannot be
   * bypassed without editing this function.
   */
  /** The plans, as the page shows them. Names and prices live in lib/pricing. */
  const PLANS_SHOWN: readonly PlanShown[] = PLAN_ORDER.map((id) => {
    const p = PLANS[id];
    return { id: p.id, name: p.name, price_cents: p.price_cents, currency: p.currency, blurb: p.blurb, recurring: p.kind === "subscription", needs_account: p.needs_account };
  });

  function envelope(
    result: AnalysisResult,
    tier: ViewerTier,
    meta: Omit<ResponseMeta, "result_url" | "share_url" | "source_document_retained" | "purchasable" | "price_cents" | "currency" | "plans" | "reports_left" | "signed_in">,
    viewer: { reports_left: number; signed_in: boolean } = { reports_left: 0, signed_in: false },
  ): AnalyzeEnvelope {
    return {
      analysis: gate(result, tier),
      meta: {
        source_document_retained: false,
        ...meta,
        result_url: resultUrl(result.analysis_id),
        share_url: absoluteUrl(resultUrl(result.analysis_id)),
        // A clean lease is free in full and an unread document has nothing
        // to sell, so neither offers anything to buy.
        purchasable: tier === "anon" && isPurchasable(result),
        price_cents: REPORT_PRICE_CENTS,
        currency: REPORT_CURRENCY,
        plans: PLANS_SHOWN,
        reports_left: viewer.reports_left,
        signed_in: viewer.signed_in,
      },
    };
  }

  /** Who is reading, as far as the envelope needs to know. */
  async function viewerFor(request: Request, info: RequestInfo = {}): Promise<{ reports_left: number; signed_in: boolean }> {
    const user = await currentUser(request, info);
    if (user === null) return { reports_left: 0, signed_in: false };
    const left = deps.entitlements === undefined ? 0 : await deps.entitlements.credits(user.user_id);
    return { reports_left: left, signed_in: true };
  }

  async function analyze(parsed: ParsedBody, request: Request, info: RequestInfo, onProgress: (s: ProgressStep) => void): Promise<AnalyzeEnvelope> {
    let discardedAt: string | null = null;
    const output = await runAnalysis({
      source: parsed.source,
      context: parsed.context,
      master_lease_attached: parsed.master_lease_attached,
      classifier: deps.classifier,
      ...(deps.classificationCache !== undefined ? { cache: deps.classificationCache } : {}),
      ...(deps.cacheNamespace !== undefined ? { cacheNamespace: deps.cacheNamespace } : {}),
      onProgress: (step) => {
        if (step === "scanning" && parsed.bytes !== null && discardedAt === null) {
          // Extraction has returned; the lease bytes are no longer needed by anyone.
          discardSource(parsed.bytes);
          discardedAt = new Date(now()).toISOString();
        }
        onProgress(step);
      },
      ...(deps.ids !== undefined ? { ids: deps.ids } : {}),
    });
    if (parsed.bytes !== null && discardedAt === null) {
      discardSource(parsed.bytes);
      discardedAt = new Date(now()).toISOString();
    }
    if (discardedAt === null) discardedAt = new Date(now()).toISOString(); // pasted text: nothing to zero, but the moment still applies
    // A document we could not read, which happened to surface nothing, is an
    // extraction problem. It must never render as "your lease looks normal",
    // and never as a paywall over an empty preview. Nothing is stored.
    if (isUnreliableEmptyResult(output.result)) {
      throw new RequestError(
        422,
        "unreadable_document",
        "We couldn't read enough of this document to check it properly.",
        "It came through too faintly to trust, and we won't guess at what it says. Ask whoever sent it for the original file, or copy the text of the lease and paste it in.",
      );
    }
    // A signed-in reader's analyses land on their list without being
    // claimed one at a time. Signing in is never required to run one, so
    // this is null for almost everybody.
    const owner = await currentUser(request, info);
    await deps.store.put({
      analysis_id: output.result.analysis_id,
      user_id: owner === null ? null : owner.user_id,
      tier: DEFAULT_TIER,
      created_at: output.result.created_at,
      result: output.result,
    });
    const tier = await resolveTier(request, output.result, info);
    return envelope(output.result, tier, { source_discarded_at: discardedAt, classification_mode: output.classification_mode }, await viewerFor(request, info));
  }

  function errorResponse(e: unknown): Response {
    if (e instanceof RequestError) return e.toResponse();
    if (e instanceof ExtractionError) {
      // The reader gets the plain message; the log gets why. A parse failure
      // with no detail is undebuggable once it is happening to someone else.
      log("extraction.failed", { code: e.code, detail: e.detail });
      // `DEBUG_EXTRACTION=1` also returns the detail to the caller. Off by
      // default because the detail can carry server paths, but on a hosted
      // platform whose logs you cannot reach, the alternative is guessing —
      // which is how an afternoon disappears.
      const debug = process.env["DEBUG_EXTRACTION"] === "1" && e.detail !== null ? { detail: e.detail } : {};
      return fail(422, e.code, e.message, { hint: e.hint, ...debug });
    }
    log("internal error", { error: e instanceof Error ? e.stack ?? e.message : String(e) });
    return fail(500, "internal_error", "Something went wrong while analyzing this lease.", { hint: "Please try again. If it keeps failing, paste the lease text instead of uploading the file." });
  }

  function errorEvent(e: unknown): string {
    if (e instanceof RequestError) return sseEvent("error", { code: e.code, message: e.message, ...(e.hint !== undefined ? { hint: e.hint } : {}) });
    if (e instanceof ExtractionError) {
      log("extraction.failed", { code: e.code, detail: e.detail });
      return sseEvent("error", { code: e.code, message: e.message, hint: e.hint });
    }
    log("internal error", { error: e instanceof Error ? e.stack ?? e.message : String(e) });
    return sseEvent("error", { code: "internal_error", message: "Something went wrong while analyzing this lease." });
  }

  async function handleAnalyze(request: Request, url: URL, info: RequestInfo): Promise<Response> {
    const decision = await limiter.check(rateLimitKey(callerIp(request, info)));
    if (!decision.allowed) {
      return fail(429, "rate_limited", "Too many analyses from this address. Please wait and try again.", {}, { "retry-after": String(decision.retryAfterSeconds) });
    }

    let parsed: ParsedBody;
    try {
      parsed = await parseBody(request);
    } catch (e) {
      return errorResponse(e);
    }
    if (!wantsStream(request, url)) {
      try {
        const body = await analyze(parsed, request, info, () => {});
        return json(body, 200, { location: body.meta.result_url });
      } catch (e) {
        return errorResponse(e);
      }
    }

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (s: string): void => controller.enqueue(encoder.encode(s));
        try {
          const body = await analyze(parsed, request, info, (step) => send(sseEvent("progress", { step })));
          send(sseEvent("result", body));
        } catch (e) {
          send(errorEvent(e));
        } finally {
          controller.close();
        }
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" },
    });
  }

  const INDEXING_MARKER = "<!--head:indexing-->";
  const PRICING_MARKER = "<!--pricing-->";

  /**
   * The price, written into the markup rather than fetched by the page.
   *
   * It has to be readable on the upload screen before anyone uploads
   * anything, which is before any request that could carry it. Putting it in
   * the served HTML also means it is in the raw document for a crawler, and
   * that a reader never watches the number appear a moment late.
   *
   * `lib/pricing.ts` remains the only place the number is written down.
   */
  const pricingBlock = (): string =>
    `<script id="pricing" type="application/json">${JSON.stringify({
      price: formatPrice(),
      price_cents: REPORT_PRICE_CENTS,
      currency: REPORT_CURRENCY,
      bullets: UNLOCK_BULLETS,
      plans: PLANS_SHOWN,
      checks_run: CHECKS_RUN,
      sample_url: "/sample",
    }).replace(/</g, "\\u003c")}</script>`;

  /**
   * The page, with its indexing directives filled in for this route.
   *
   * A result page gets a robots meta tag AND an `X-Robots-Tag` header. The
   * header is the one that matters when the page is reached through print
   * or email flows, where markup can be stripped or rewritten. An indexable
   * page gets a single canonical tag instead.
   */
  function htmlPage(path: string): Response {
    const noIndex = isNoIndexPath(path);
    const head = noIndex ? noIndexTag() : canonicalTag(path);
    // Drop the note that explains the marker along with the marker itself.
    const body = (deps.html ?? "")
      .replace(/<!-- Replaced by the server[\s\S]*?-->\s*/g, "")
      .replace(INDEXING_MARKER, head)
      .replace(PRICING_MARKER, pricingBlock())
      .replaceAll("{{PRICE}}", formatPrice(PLANS.single.price_cents))
      .replaceAll("{{PRICE_TRIO}}", formatPrice(PLANS.trio.price_cents))
      .replaceAll("{{PRICE_UNLIMITED}}", formatPrice(PLANS.unlimited.price_cents));
    const headers: Record<string, string> = {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-cache",
    };
    if (noIndex) headers["x-robots-tag"] = NOINDEX_DIRECTIVE;
    return new Response(body, { status: 200, headers });
  }

  // -------------------------------------------------------------------------
  // Signing in
  // -------------------------------------------------------------------------

  const mailer = deps.mailer ?? createConsoleMailer((m) => log(m));

  /** The signed-in person, or null. Never required to read a report. */
  /**
   * Who is reading, however this deployment establishes that.
   *
   * `info.user` is the host having already verified a session — Clerk, in
   * the Next app. It wins outright: where an external identity provider is
   * in play, our own session cookie is a leftover, and preferring it would
   * let a stale cookie outrank a live sign-in.
   *
   * The local row is created on first sight, because entitlements, credits
   * and saved analyses are all keyed to a user_id that has to exist in our
   * database whether or not we are the ones authenticating it.
   */
  async function currentUser(request: Request, info: RequestInfo = {}): Promise<User | null> {
    if (info.user !== undefined) return deps.auth === undefined ? { ...info.user, created_at: new Date(now()).toISOString(), password_hash: null } : localUserFor(info.user);
    if (deps.auth === undefined) return null;
    const token = readSessionCookie(request);
    if (token === null) return null;
    return deps.auth.userForSession(hashToken(token), new Date(now()).toISOString());
  }

  /** The row for an externally authenticated user, created if this is the first time. */
  async function localUserFor(external: { user_id: string; email: string }): Promise<User> {
    const at = new Date(now()).toISOString();
    const existing = await deps.auth!.userByEmail(external.email);
    if (existing !== null) return existing;
    const user: User = { user_id: external.user_id, email: external.email, created_at: at, password_hash: null };
    await deps.auth!.createUser(user);
    log("auth.user_created", { user_id: user.user_id, via: "external" });
    return user;
  }

  /** Starts a session for a user and returns the cookie header for it. */
  async function beginSession(user: User, at: string): Promise<string> {
    const session = newToken();
    await deps.auth!.createSession({
      session_hash: hashToken(session),
      user_id: user.user_id,
      created_at: at,
      expires_at: new Date(now() + SESSION_TTL_MS).toISOString(),
    });
    return sessionCookie(session, Math.floor(SESSION_TTL_MS / 1000));
  }

  /** Reads `{ email, password }` off a request, or says what is wrong with it. */
  async function readCredentials(request: Request): Promise<{ email: string; password: string; claim: string | null } | Response> {
    try {
      const body = (await request.json()) as { email?: unknown; password?: unknown; claim_analysis_id?: unknown };
      if (typeof body.email !== "string" || !looksLikeEmail(body.email.trim())) {
        return fail(400, "invalid_email", "That doesn't look like an email address.", { hint: "Check it and try again." });
      }
      if (typeof body.password !== "string" || body.password === "") {
        return fail(400, "missing_password", "Please type your password.");
      }
      const claim = typeof body.claim_analysis_id === "string" && UUID_LIKE.test(body.claim_analysis_id) ? body.claim_analysis_id : null;
      return { email: normalizeEmail(body.email), password: body.password, claim };
    } catch {
      return fail(400, "invalid_request", "We couldn't read that request.");
    }
  }

  /** Attaches the report someone was reading when they made an account. */
  async function claimFor(user: User, analysisId: string | null): Promise<void> {
    if (analysisId === null || deps.store.attachUser === undefined) return;
    const attached = await deps.store.attachUser(analysisId, user.user_id);
    log("auth.claim", { analysis_id: analysisId, attached });
  }

  /**
   * Creating an account with a password.
   *
   * An address that already has one is told so plainly. That does reveal
   * that the address is registered, which is the accepted trade: the
   * alternative is telling someone their account was created when it was
   * not, and leaving them unable to get in.
   */
  async function handleSignup(request: Request, info: RequestInfo): Promise<Response> {
    if (deps.auth === undefined) return fail(503, "auth_unavailable", "Signing in isn't switched on right now.", { hint: "Your report is still at its own link, and always will be." });
    const decision = await limiter.check(`signup:${rateLimitKey(callerIp(request, info))}`);
    if (!decision.allowed) return fail(429, "rate_limited", "Too many accounts from this address.", {}, { "retry-after": String(decision.retryAfterSeconds) });

    const parsed = await readCredentials(request);
    if (parsed instanceof Response) return parsed;
    const { email, password, claim } = parsed;

    if (passwords === null) return noPasswords();
    const problem = passwords.check(password, email);
    if (problem !== null) return fail(400, problem.code, problem.message);

    const at = new Date(now()).toISOString();
    const existing = await deps.auth.userByEmail(email);
    if (existing !== null) {
      // An account with no password yet — made by an emailed link or by a
      // purchase — is a real account. Setting one here would let a stranger
      // take it over, so it goes through email instead.
      return fail(409, "already_registered", "That address already has an account.", {
        hint: existing.password_hash ? "Log in instead, or use the emailed link if you've forgotten the password." : "Use the emailed link to get in, and you can set a password afterwards.",
      });
    }

    const user: User = { user_id: `usr_${newToken().slice(0, 22)}`, email, created_at: at, password_hash: await passwords.hash(password) };
    await deps.auth.createUser(user);
    await claimFor(user, claim);
    log("auth.user_created", { user_id: user.user_id, via: "password" });
    return json({ signed_in: true, email: user.email }, 200, { "set-cookie": await beginSession(user, at), "cache-control": "no-store" });
  }

  /**
   * Logging in.
   *
   * One answer for a wrong password and for an address with no account, and
   * the same amount of work done either way, so this route cannot be used to
   * ask who has an account here.
   */
  async function handleLogin(request: Request, info: RequestInfo): Promise<Response> {
    if (deps.auth === undefined) return fail(503, "auth_unavailable", "Signing in isn't switched on right now.");
    const decision = await limiter.check(`login:${rateLimitKey(callerIp(request, info))}`);
    if (!decision.allowed) return fail(429, "rate_limited", "Too many attempts from this address.", {}, { "retry-after": String(decision.retryAfterSeconds) });

    const parsed = await readCredentials(request);
    if (parsed instanceof Response) return parsed;
    const { email, password, claim } = parsed;

    if (passwords === null) return noPasswords();
    const user = await deps.auth.userByEmail(email);
    let ok = false;
    if (user !== null && typeof user.password_hash === "string" && user.password_hash !== "") {
      ok = await passwords.verify(password, user.password_hash);
    } else {
      // The same work either way, so how long this takes cannot be read as
      // an answer to "does this address have an account here".
      await passwords.fakeVerify(password);
    }
    if (!ok || user === null) {
      log("auth.login_failed", { ip: callerIp(request, info) });
      return fail(401, "bad_credentials", "That email and password don't match.", { hint: "Check them and try again, or have us email you a link instead." });
    }

    const at = new Date(now()).toISOString();
    // Cost parameters go up over time; a correct password is the one moment
    // we hold the plaintext and can quietly rewrite the hash.
    if (typeof user.password_hash === "string" && passwords.needsRehash(user.password_hash)) {
      await deps.auth.setPassword(user.user_id, await passwords.hash(password));
    }
    await claimFor(user, claim);
    return json({ signed_in: true, email: user.email }, 200, { "set-cookie": await beginSession(user, at), "cache-control": "no-store" });
  }

  /**
   * Setting a password on an account that has none, or changing one.
   *
   * Signed-in only, and an account that already has a password must prove
   * it knows the old one, so a borrowed session cannot lock the owner out.
   */
  async function handleSetPassword(request: Request, info: RequestInfo = {}): Promise<Response> {
    if (deps.auth === undefined) return fail(503, "auth_unavailable", "Signing in isn't switched on right now.");
    if (passwords === null) return noPasswords();
    const user = await currentUser(request, info);
    if (user === null) return fail(401, "not_signed_in", "You're not signed in.");

    let password: string;
    let current: string | null = null;
    try {
      const body = (await request.json()) as { password?: unknown; current_password?: unknown };
      if (typeof body.password !== "string") return fail(400, "missing_password", "Please type the password you want.");
      password = body.password;
      if (typeof body.current_password === "string") current = body.current_password;
    } catch {
      return fail(400, "invalid_request", "We couldn't read that request.");
    }

    if (typeof user.password_hash === "string" && user.password_hash !== "") {
      if (current === null || !(await passwords.verify(current, user.password_hash))) {
        return fail(401, "bad_credentials", "That isn't your current password.");
      }
    }
    const problem = passwords.check(password, user.email);
    if (problem !== null) return fail(400, problem.code, problem.message);

    await deps.auth.setPassword(user.user_id, await passwords.hash(password));
    log("auth.password_set", { user_id: user.user_id });
    return json({ password_set: true }, 200, { "cache-control": "no-store" });
  }

  /**
   * Asks for a sign-in link.
   *
   * The answer is the same whether or not that address has an account, and
   * whether or not it is deliverable. Anything else turns this route into a
   * way to ask "does this person use your site", which is not ours to tell.
   *
   * No account is created here. A typo'd address should not leave a ghost
   * account behind, so the user is created when a link is actually clicked.
   */
  async function handleAuthRequest(request: Request, info: RequestInfo): Promise<Response> {
    if (deps.auth === undefined) return fail(503, "auth_unavailable", "Signing in isn't switched on right now.", { hint: "Your report is still at its own link, and always will be." });

    const decision = await limiter.check(`auth:${rateLimitKey(callerIp(request, info))}`);
    if (!decision.allowed) {
      return fail(429, "rate_limited", "Too many sign-in links requested from this address.", {}, { "retry-after": String(decision.retryAfterSeconds) });
    }

    let email: string;
    let claim: string | null = null;
    try {
      const body = (await request.json()) as { email?: unknown; claim_analysis_id?: unknown };
      if (typeof body.email !== "string" || !looksLikeEmail(body.email.trim())) {
        return fail(400, "invalid_email", "That doesn't look like an email address.", { hint: "Check it and try again." });
      }
      email = normalizeEmail(body.email);
      if (typeof body.claim_analysis_id === "string" && UUID_LIKE.test(body.claim_analysis_id)) claim = body.claim_analysis_id;
    } catch {
      return fail(400, "invalid_request", "That request didn't include an email address.");
    }

    const token = newToken();
    const issued = new Date(now());
    await deps.auth.createLoginToken({
      token_hash: hashToken(token),
      email,
      created_at: issued.toISOString(),
      expires_at: new Date(issued.getTime() + LINK_TTL_MS).toISOString(),
      used_at: null,
      claim_analysis_id: claim,
    });

    const link = magicLink(token);
    try {
      const message = signInEmail(link);
      await mailer.send({ to: email, subject: message.subject, text: message.text });
    } catch (e) {
      // The token is already written, so the link is valid; only delivery
      // failed. Say the same thing either way rather than confirming the
      // address exists by failing differently for it.
      log("auth.email_failed", { error: String(e) });
    }
    return json({ sent: true });
  }

  /**
   * The link in the email.
   *
   * Consuming the token and marking it used is one statement in the store,
   * so clicking twice signs you in once. On success this redirects rather
   * than rendering, which gets the token out of the address bar and out of
   * the browser history.
   */
  async function handleAuthCallback(request: Request, url: URL): Promise<Response> {
    if (deps.auth === undefined) return redirect("/", {});
    const token = url.searchParams.get("token");
    if (token === null || token === "") return redirect("/?signin=invalid", {});

    const nowIso = new Date(now()).toISOString();
    const record = await deps.auth.consumeLoginToken(hashToken(token), nowIso);
    if (record === null) {
      // Expired, already used, or never existed. One message for all three:
      // which one it was is not something a stranger should learn.
      return redirect("/?signin=expired", {});
    }

    let user = await deps.auth.userByEmail(record.email);
    if (user === null) {
      user = { user_id: `usr_${newToken().slice(0, 22)}`, email: record.email, created_at: nowIso };
      await deps.auth.createUser(user);
      log("auth.user_created", { user_id: user.user_id });
    }

    // The analysis they were looking at when they asked for the link.
    if (record.claim_analysis_id !== null && deps.store.attachUser !== undefined) {
      const attached = await deps.store.attachUser(record.claim_analysis_id, user.user_id);
      log("auth.claim", { analysis_id: record.claim_analysis_id, attached });
    }

    const session = newToken();
    await deps.auth.createSession({
      session_hash: hashToken(session),
      user_id: user.user_id,
      created_at: nowIso,
      expires_at: new Date(now() + SESSION_TTL_MS).toISOString(),
    });
    return redirect("/account", { "set-cookie": sessionCookie(session, Math.floor(SESSION_TTL_MS / 1000)) });
  }

  async function handleSignOut(request: Request): Promise<Response> {
    const token = readSessionCookie(request);
    if (token !== null && deps.auth !== undefined) await deps.auth.deleteSession(hashToken(token));
    return json({ signed_out: true }, 200, { "set-cookie": clearedSessionCookie() });
  }

  /**
   * The only signed-in surface: a list of past analyses.
   *
   * Summaries, not reports. Each row is a date, a score and a link to the
   * report itself, which is gated exactly as it would be for anyone else.
   */
  async function handleAccount(request: Request, info: RequestInfo = {}): Promise<Response> {
    const user = await currentUser(request, info);
    if (user === null) return json({ signed_in: false, analyses: [] }, 401, { "cache-control": "no-store" });
    const analyses = deps.store.listByUser !== undefined ? await deps.store.listByUser(user.user_id, ACCOUNT_LIST_LIMIT) : [];
    const at = new Date(now()).toISOString();
    const subscription = deps.entitlements !== undefined ? await deps.entitlements.subscription(user.user_id) : null;
    return json(
      {
        signed_in: true,
        email: user.email,
        // So the page can offer to set one to an account made by an
        // emailed link or by a purchase, which has none yet.
        has_password: typeof user.password_hash === "string" && user.password_hash !== "",
        analyses,
        reports_left: deps.entitlements !== undefined ? await deps.entitlements.credits(user.user_id) : 0,
        subscribed: isActiveSubscription(subscription, at),
        subscription_ends: subscription === null ? null : subscription.current_period_end,
      },
      200,
      { "cache-control": "no-store" },
    );
  }

  // -------------------------------------------------------------------------
  // Paying for a report
  // -------------------------------------------------------------------------

  /**
   * Finds the account that paid, creating one if this is their first time.
   *
   * A single report needs no account and gets none. A trio and a
   * subscription both have to belong to somebody: the remaining reports and
   * the renewal have nowhere else to live. So paying for either creates the
   * account, using the address Stripe already collected, and we email a
   * sign-in link afterwards so they can reach it from any device.
   */
  async function accountForPurchase(email: string | null, at: string): Promise<User | null> {
    if (deps.auth === undefined || email === null) return null;
    const normalized = normalizeEmail(email);
    if (!looksLikeEmail(normalized)) return null;
    const existing = await deps.auth.userByEmail(normalized);
    if (existing !== null) return existing;
    const user: User = { user_id: `usr_${newToken().slice(0, 22)}`, email: normalized, created_at: at };
    await deps.auth.createUser(user);
    log("auth.user_created", { user_id: user.user_id, via: "purchase" });
    return user;
  }

  /** Emails a sign-in link to someone who has just bought an account's worth. */
  async function sendSignInLink(user: User, at: string): Promise<void> {
    if (deps.auth === undefined) return;
    const token = newToken();
    await deps.auth.createLoginToken({
      token_hash: hashToken(token),
      email: user.email,
      created_at: at,
      expires_at: new Date(Date.parse(at) + LINK_TTL_MS).toISOString(),
      used_at: null,
      claim_analysis_id: null,
    });
    try {
      const message = signInEmail(magicLink(token));
      await mailer.send({ to: user.email, subject: message.subject, text: message.text });
    } catch (e) {
      log("auth.email_failed", { error: String(e) });
    }
  }

  /** Writes the unlock for one report. Idempotent: granting twice is not an error. */
  async function grantReport(analysisId: string, source: { session_id: string; amount_cents: number; currency: string }, at: string): Promise<void> {
    if (deps.entitlements === undefined) return;
    await deps.entitlements.grant({
      analysis_id: analysisId,
      granted_at: at,
      stripe_session_id: source.session_id,
      amount_cents: source.amount_cents,
      currency: source.currency,
    });
    log("entitlement.granted", { analysis_id: analysisId, session_id: source.session_id });
  }

  /**
   * Starts a hosted Checkout session.
   *
   * It refuses anything there is no honest reason to charge for: a report
   * that does not exist, one that is free because the lease is clean or
   * because we could not read the document, and one that is already paid.
   * Those checks apply to the report; buying a trio or a subscription with
   * no report in hand is fine, and skips them.
   */
  async function handleCheckout(request: Request, info: RequestInfo = {}): Promise<Response> {
    if (deps.checkout === undefined || deps.entitlements === undefined) {
      return fail(503, "checkout_unavailable", "Payment isn't switched on right now.", { hint: "Nothing was charged. Your report stays at its link and you can come back to it." });
    }

    let analysisId: string | null = null;
    let plan: PlanId = DEFAULT_PLAN;
    try {
      const body = (await request.json()) as { analysis_id?: unknown; plan?: unknown };
      if (typeof body.analysis_id === "string") {
        if (!UUID_LIKE.test(body.analysis_id)) return fail(400, "invalid_request", "That request didn't name a report to unlock.");
        analysisId = body.analysis_id;
      }
      if (body.plan !== undefined) {
        if (!isPlanId(body.plan)) return fail(400, "invalid_request", "That isn't one of the plans.");
        plan = body.plan;
      }
    } catch {
      return fail(400, "invalid_request", "We couldn't read that request.");
    }

    // A single report is a purchase of one specific report, so it must name one.
    if (analysisId === null && PLANS[plan].reports === 1) {
      return fail(400, "invalid_request", "That request didn't name a report to unlock.");
    }

    if (analysisId !== null) {
      const row = await deps.store.get(analysisId);
      if (row === null) return fail(404, "not_found", "No analysis with that id.");
      if (await deps.entitlements.isPaid(analysisId)) {
        return json({ already_paid: true, result_url: resultUrl(analysisId) });
      }
      if (!isPurchasable(row.result)) {
        return fail(400, "nothing_to_sell", "This report is already free in full.", { hint: "There is nothing behind a paywall here." });
      }
    }

    const signedIn = await currentUser(request, info);
    try {
      const session = await deps.checkout.createSession({
        analysis_id: analysisId,
        plan,
        success_url: successUrl(analysisId),
        cancel_url: cancelUrl(analysisId),
        ...(signedIn !== null ? { customer_email: signedIn.email } : {}),
      });
      log("checkout.session.created", { analysis_id: analysisId, plan, session_id: session.id });
      return json({ url: session.url, session_id: session.id, plan });
    } catch (e) {
      log("checkout.session.failed", { analysis_id: analysisId, plan, error: String(e) });
      return fail(502, "checkout_failed", "We couldn't start the payment.", { hint: "Nothing was charged. Please try again in a moment." });
    }
  }

  /**
   * The Stripe webhook. The only thing in this codebase that grants access.
   *
   * Order matters: the signature is checked before anything is read, and the
   * event id is recorded before anything is granted. A redelivery of an
   * event we have already handled does nothing and still answers 200, which
   * is what tells Stripe to stop retrying.
   */
  async function handleWebhook(request: Request): Promise<Response> {
    if (deps.checkout === undefined || deps.entitlements === undefined) {
      return fail(503, "checkout_unavailable", "Payments are not configured on this server.");
    }
    const signature = request.headers.get("stripe-signature");
    if (signature === null) return fail(400, "missing_signature", "No Stripe signature on that request.");

    // The exact bytes Stripe signed. Parsing before verifying would mean
    // acting on a body we have not authenticated.
    const payload = await request.text();
    let event: CheckoutEvent;
    try {
      event = deps.checkout.constructEvent(payload, signature);
    } catch (e) {
      log("stripe.signature_rejected", { error: String(e) });
      return fail(400, "bad_signature", "That request was not signed by Stripe.");
    }

    const at = new Date(now()).toISOString();
    const first = await deps.entitlements.markEventSeen(event.id, event.type, at);
    if (!first) {
      log("stripe.duplicate_event", { event_id: event.id, type: event.type });
      return json({ received: true, duplicate: true });
    }

    // A subscription changing state: renewed, cancelled, or the card failed.
    // Reports already unlocked stay unlocked; what lapses is unlocking more.
    if (event.subscription !== null) {
      const existing = await deps.entitlements.subscriptionByStripeId(event.subscription.id);
      if (existing === null) {
        log("stripe.subscription_unknown", { subscription_id: event.subscription.id });
        return json({ received: true, ignored: "unknown subscription" });
      }
      await deps.entitlements.putSubscription({
        ...existing,
        status: event.type === "customer.subscription.deleted" ? "canceled" : event.subscription.status,
        current_period_end: event.subscription.current_period_end,
        updated_at: at,
      });
      log("subscription.updated", { user_id: existing.user_id, status: event.subscription.status });
      return json({ received: true, subscription: event.subscription.id });
    }

    if (event.type !== "checkout.session.completed" || event.session === null) {
      return json({ received: true, ignored: event.type });
    }
    const session = event.session;
    if (session.payment_status !== "paid" && session.payment_status !== "no_payment_required") {
      log("stripe.session_not_paid", { session_id: session.id, payment_status: session.payment_status });
      return json({ received: true, ignored: "unpaid" });
    }

    const plan = session.plan !== null ? PLANS[session.plan] : PLANS[DEFAULT_PLAN];
    const source = { session_id: session.id, amount_cents: session.amount_total ?? plan.price_cents, currency: session.currency ?? plan.currency };
    const unlockedNow = session.analysis_id !== null && UUID_LIKE.test(session.analysis_id);
    if (unlockedNow) await grantReport(session.analysis_id!, source, at);
    else if (session.analysis_id !== null) log("stripe.session_bad_analysis", { session_id: session.id });

    // Anything beyond this one report needs somewhere to live.
    if (!plan.needs_account) {
      if (!unlockedNow) log("stripe.session_without_analysis", { session_id: session.id });
      return json({ received: true, plan: plan.id, granted: unlockedNow ? session.analysis_id : null });
    }

    const user = await accountForPurchase(session.email, at);
    if (user === null) {
      // Paid for something that needs an account, and Stripe gave us no
      // usable address. Loud, because it needs a human: the report they
      // were reading is unlocked, but the rest of what they bought is not.
      log("stripe.purchase_without_email", { session_id: session.id, plan: plan.id });
      // `granted` is reported even here: the report itself was unlocked
      // above, and a reply that mentions only what failed reads, to whoever
      // is looking at a Stripe log at 2am, as though nothing happened.
      return json({ received: true, plan: plan.id, granted: unlockedNow ? session.analysis_id : null, ignored: "no email" });
    }

    if (unlockedNow && deps.store.attachUser !== undefined) await deps.store.attachUser(session.analysis_id!, user.user_id);

    if (plan.kind === "subscription" && session.subscription_id !== null) {
      await deps.entitlements.putSubscription({
        user_id: user.user_id,
        stripe_subscription_id: session.subscription_id,
        status: "active",
        // Stripe's own period end arrives on the subscription events. Until
        // one does, a month from now is the honest default.
        current_period_end: new Date(now() + 31 * 24 * 60 * 60 * 1000).toISOString(),
        updated_at: at,
      });
      log("subscription.started", { user_id: user.user_id, subscription_id: session.subscription_id });
    } else {
      const credits = creditsFor(plan, unlockedNow);
      await deps.entitlements.addCredits(user.user_id, credits, at);
      log("credits.added", { user_id: user.user_id, credits });
    }

    await sendSignInLink(user, at);
    return json({ received: true, plan: plan.id, user: user.user_id, granted: unlockedNow ? session.analysis_id : null });
  }

  /**
   * Unlocking a report with something already bought.
   *
   * A subscriber does not come through here: opening a report unlocks it.
   * This is for spending one of a trio, which is a deliberate act because
   * it uses something up.
   */
  async function handleUnlock(request: Request, info: RequestInfo = {}): Promise<Response> {
    if (deps.entitlements === undefined) return fail(503, "checkout_unavailable", "Payment isn't switched on right now.");
    const user = await currentUser(request, info);
    if (user === null) return fail(401, "not_signed_in", "You're not signed in.", { hint: "Reports you have bought are on your list once you sign in." });

    let analysisId: string;
    try {
      const body = (await request.json()) as { analysis_id?: unknown };
      if (typeof body.analysis_id !== "string" || !UUID_LIKE.test(body.analysis_id)) return fail(400, "invalid_request", "That request didn't name a report to unlock.");
      analysisId = body.analysis_id;
    } catch {
      return fail(400, "invalid_request", "That request didn't name a report to unlock.");
    }

    const row = await deps.store.get(analysisId);
    if (row === null) return fail(404, "not_found", "No analysis with that id.");
    if (await deps.entitlements.isPaid(analysisId)) return json({ unlocked: true, already: true, result_url: resultUrl(analysisId) });
    if (!isPurchasable(row.result)) return fail(400, "nothing_to_sell", "This report is already free in full.");

    const at = new Date(now()).toISOString();
    if (!(await deps.entitlements.spendCredit(user.user_id, at))) {
      return fail(402, "no_reports_left", "You don't have any reports left.", { hint: "You can buy this one on its own, or another three." });
    }
    await grantReport(analysisId, { session_id: "credit", amount_cents: 0, currency: REPORT_CURRENCY }, at);
    if (deps.store.attachUser !== undefined) await deps.store.attachUser(analysisId, user.user_id);
    return json({ unlocked: true, remaining: await deps.entitlements.credits(user.user_id), result_url: resultUrl(analysisId) });
  }

  /**
   * Whether a report is unlocked yet.
   *
   * The page returning from Stripe polls this. The redirect itself grants
   * nothing, so between paying and the webhook landing there is a real gap,
   * and this is what the waiting state watches.
   */
  async function handleEntitlement(id: string): Promise<Response> {
    if (!UUID_LIKE.test(id)) return fail(404, "not_found", "No analysis with that id.");
    const paid = deps.entitlements !== undefined && (await deps.entitlements.isPaid(id));
    return json({ analysis_id: id, paid }, 200, { "cache-control": "no-store" });
  }

  /** Browsers get the page (which then fetches the JSON); API clients get JSON. */
  const wantsHtml = (request: Request): boolean =>
    deps.html !== undefined && (request.headers.get("accept") ?? "").includes("text/html");

  /**
   * Model prose for a report someone has paid for.
   *
   * Written on the first paid view and served from the cache on every later
   * one, so the wait is paid once per report rather than once per read.
   *
   * Deliberately not in the Stripe webhook: that has to answer quickly or
   * Stripe retries it, and this is a dozen model calls. The moment someone
   * opens the report they just bought is the one moment they expect to wait.
   *
   * Any failure returns the report unchanged. They have already paid — a
   * model problem must cost them wording, never the report itself.
   */
  async function withProse(result: AnalysisResult, tier: ViewerTier): Promise<AnalysisResult> {
    if (tier !== "paid" || deps.classifier === null || deps.proseCache === undefined || result.flags.length === 0) return result;
    try {
      const prose = await writeProseForFlags(result.flags, deps.classifier, {
        cache: deps.proseCache,
        ...(deps.proseCacheNamespace !== undefined ? { cacheNamespace: deps.proseCacheNamespace } : {}),
        ...(deps.classificationCache !== undefined ? { decisions: deps.classificationCache } : {}),
        ...(deps.cacheNamespace !== undefined ? { decisionNamespace: deps.cacheNamespace } : {}),
        concurrency: 4,
      });
      if (prose.size > 0) log("prose.written", { analysis_id: result.analysis_id, flags: prose.size, of: result.flags.length });
      return applyProse(result, prose);
    } catch (e) {
      log("prose.failed", { analysis_id: result.analysis_id, error: e instanceof Error ? e.message : String(e) });
      return result;
    }
  }

  async function handleResult(request: Request, id: string, info: RequestInfo = {}): Promise<Response> {
    if (!UUID_LIKE.test(id)) return fail(404, "not_found", "No analysis with that id.");
    const row = await deps.store.get(id);
    if (row === null) return fail(404, "not_found", "No analysis with that id.");
    const tier = await resolveTier(request, row.result, info);
    const result = await withProse(row.result, tier);
    const body = envelope(result, tier, { source_discarded_at: null, classification_mode: null }, await viewerFor(request, info));
    // A paid report never changes, so it may be cached hard. A gated one is
    // one payment away from changing, and a cached copy of the locked
    // version would survive the payment and hide what the reader just
    // bought. Sessionless URL holding a person's lease either way: never
    // indexable, including when a crawler follows a shared link.
    const caching = isGated(body.analysis) ? "no-store" : "private, max-age=31536000, immutable";
    return json(body, 200, { "cache-control": caching, "x-robots-tag": NOINDEX_DIRECTIVE });
  }

  return {
    async fetch(request: Request, info: RequestInfo = {}): Promise<Response> {
      const url = new URL(request.url);
      const path = url.pathname.replace(/\/+$/, "") || "/";

      if (request.method === "GET" && path === "/healthz") return json({ ok: true });

      if ((request.method === "GET" || request.method === "HEAD") && path === "/robots.txt") {
        return new Response(robotsTxt(), { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
      }
      if ((request.method === "GET" || request.method === "HEAD") && path === "/sitemap.xml") {
        return new Response(sitemapXml(), { status: 200, headers: { "content-type": "application/xml; charset=utf-8" } });
      }

      if ((request.method === "GET" || request.method === "HEAD") && (path === "/" || path === "/index.html")) {
        return deps.html !== undefined ? htmlPage("/") : fail(404, "not_found", "No such route.");
      }

      // What we store, written out. Indexable: it is about the product,
      // not about anybody's lease.
      if ((request.method === "GET" || request.method === "HEAD") && path === "/privacy") {
        return deps.html !== undefined ? htmlPage("/privacy") : fail(404, "not_found", "No such route.");
      }

      // The sample: a real generated report, masked, that anyone can read
      // before paying. The page is the same front end in a sample mode.
      if ((request.method === "GET" || request.method === "HEAD") && path === "/sample") {
        return deps.html !== undefined && deps.sampleReport !== undefined ? htmlPage("/sample") : fail(404, "not_found", "No such route.");
      }
      if ((request.method === "GET" || request.method === "HEAD") && path === "/sample-report.json") {
        if (deps.sampleReport === undefined) return fail(404, "not_found", "No such route.");
        return new Response(deps.sampleReport, {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=3600" },
        });
      }

      if (path === "/api/auth/signup") {
        if (request.method !== "POST") return fail(405, "method_not_allowed", "Use POST.", {}, { allow: "POST" });
        return handleSignup(request, info);
      }
      if (path === "/api/auth/login") {
        if (request.method !== "POST") return fail(405, "method_not_allowed", "Use POST.", {}, { allow: "POST" });
        return handleLogin(request, info);
      }
      if (path === "/api/auth/password") {
        if (request.method !== "POST") return fail(405, "method_not_allowed", "Use POST.", {}, { allow: "POST" });
        return handleSetPassword(request, info);
      }
      if (path === "/api/auth/request") {
        if (request.method !== "POST") return fail(405, "method_not_allowed", "Use POST.", {}, { allow: "POST" });
        return handleAuthRequest(request, info);
      }
      if (path === "/auth/callback") {
        if (request.method !== "GET") return fail(405, "method_not_allowed", "Use GET.", {}, { allow: "GET" });
        return handleAuthCallback(request, url);
      }
      if (path === "/api/auth/signout") {
        if (request.method !== "POST") return fail(405, "method_not_allowed", "Use POST.", {}, { allow: "POST" });
        return handleSignOut(request);
      }
      if (path === "/api/account") {
        if (request.method !== "GET") return fail(405, "method_not_allowed", "Use GET.", {}, { allow: "GET" });
        return handleAccount(request, info);
      }
      // The signed-in list is a page like any other; it fetches /api/account.
      if ((request.method === "GET" || request.method === "HEAD") && path === "/account") {
        return deps.html !== undefined ? htmlPage("/account") : fail(404, "not_found", "No such route.");
      }

      if (path === "/api/checkout") {
        if (request.method !== "POST") return fail(405, "method_not_allowed", "Use POST.", {}, { allow: "POST" });
        return handleCheckout(request, info);
      }
      if (path === "/api/unlock") {
        if (request.method !== "POST") return fail(405, "method_not_allowed", "Use POST.", {}, { allow: "POST" });
        return handleUnlock(request, info);
      }
      if (path === "/api/stripe/webhook") {
        if (request.method !== "POST") return fail(405, "method_not_allowed", "Use POST.", {}, { allow: "POST" });
        return handleWebhook(request);
      }
      const ent = /^\/api\/entitlement\/([^/]+)$/.exec(path);
      if (ent !== null) {
        if (request.method !== "GET" && request.method !== "HEAD") return fail(405, "method_not_allowed", "Use GET.", {}, { allow: "GET" });
        return handleEntitlement(ent[1]!);
      }

      if (path === "/api/analyze") {
        if (request.method !== "POST") return fail(405, "method_not_allowed", "Use POST.", {}, { allow: "POST" });
        return handleAnalyze(request, url, info);
      }

      const m = /^\/(r|api\/analyze)\/([^/]+)$/.exec(path);
      if (m !== null) {
        if (request.method !== "GET" && request.method !== "HEAD") return fail(405, "method_not_allowed", "Use GET.", {}, { allow: "GET" });
        // /r/{id} in a browser renders the page; the page fetches /api/analyze/{id} as JSON.
        if (m[1] === "r" && wantsHtml(request)) return htmlPage(path);
        return handleResult(request, m[2]!, info);
      }

      return fail(404, "not_found", "No such route.");
    },
  };
}
