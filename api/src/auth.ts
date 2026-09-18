/**
 * auth.ts — signing in with an email link, and nothing else.
 *
 * No passwords, no OAuth, no usernames. An address goes in, a link comes
 * out, clicking it signs you in. There is nothing to remember and nothing
 * to steal from us that is not already in the reader's inbox.
 *
 * What that buys, and what it costs:
 *
 *   - Nothing here is required to read a report. `/r/{id}` works signed in
 *     or not, forever, for anyone holding the link. Signing in adds one
 *     thing: a list of the reports you have run.
 *   - The link is a bearer credential for the few minutes it lives. So it
 *     is single-use, short-lived, and stored only as a hash — a stolen
 *     database gives an attacker nothing to click.
 *
 * Session cookies are host-only: no `Domain` attribute, ever. A cookie
 * scoped to a parent domain is handed to every subdomain, including ones
 * we do not control yet and any we might later give to someone else.
 */

import { sha256Hex, utf8Bytes } from "@inspectmylease/engine";
import { baseUrl, isSecureOrigin } from "../../lib/origin";

/** How long a magic link is good for. Long enough to walk to a laptop. */
export const LINK_TTL_MS = 15 * 60 * 1000;

/** How long a session lasts. Long, because the alternative is re-emailing. */
export const SESSION_TTL_MS = 60 * 24 * 60 * 60 * 1000;

export const SESSION_COOKIE = "iml_session";

export interface User {
  user_id: string;
  email: string;
  created_at: string;
  /**
   * Null for an account that has no password.
   *
   * That happens two ways: somebody signed in with an emailed link before
   * passwords existed, or a purchase created the account for them. Either
   * way they can still get in by email, and can set a password afterwards.
   */
  password_hash?: string | null;
}

export interface LoginToken {
  /** sha256 of the token that was emailed. The token itself is never stored. */
  token_hash: string;
  email: string;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  /** An analysis to attach to this account the first time they sign in. */
  claim_analysis_id: string | null;
}

export interface Session {
  session_hash: string;
  user_id: string;
  created_at: string;
  expires_at: string;
}

export interface AuthStore {
  createLoginToken(t: LoginToken): Promise<void>;
  /**
   * Consumes a token: returns it and marks it used, or returns null if it
   * does not exist, has expired, or has already been used. One call, so two
   * clicks on the same link cannot both succeed.
   */
  consumeLoginToken(token_hash: string, now: string): Promise<LoginToken | null>;
  userByEmail(email: string): Promise<User | null>;
  createUser(u: User): Promise<void>;
  /** Sets or replaces an account's password. */
  setPassword(user_id: string, password_hash: string): Promise<void>;
  createSession(s: Session): Promise<void>;
  /** The user for a live session, or null if it is unknown or expired. */
  userForSession(session_hash: string, now: string): Promise<User | null>;
  deleteSession(session_hash: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

/** base64url of some bytes, without Buffer, so this file runs on any runtime. */
function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * 256 bits, URL-safe. Guessing one is not a threat model worth modelling.
 *
 * Web Crypto rather than node:crypto, so this module runs unchanged on a
 * serverless runtime. `crypto.getRandomValues` is a CSPRNG everywhere it
 * exists, which is everywhere this can run.
 */
export const newToken = (): string => base64url(crypto.getRandomValues(new Uint8Array(32)));

/**
 * What gets stored in place of a token.
 *
 * Plain sha256, not a password hash: these are 256 bits of randomness with
 * no structure to guess, so the slow hashing that protects a human-chosen
 * password buys nothing here.
 */
export const hashToken = (token: string): string => sha256Hex(token);

/**
 * Constant-time compare, for anywhere two hashes are checked by hand.
 *
 * Written out rather than taken from node:crypto so this file has no Node
 * dependency. The loop always runs to the end of the longer input, so it
 * leaks neither which byte differed nor, beyond the length itself, how far
 * the two matched.
 */
export function hashesEqual(a: string, b: string): boolean {
  const x = utf8Bytes(a);
  const y = utf8Bytes(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/**
 * Normalizes an address for lookup, so one person is one account.
 *
 * Lowercased and trimmed, and nothing further: stripping dots or `+tags`
 * is a Gmail-specific guess that silently merges two different people on
 * other providers.
 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Whether a string is plausibly an address worth emailing.
 *
 * Deliberately loose. The real check is whether the link arrives; rejecting
 * valid-but-unusual addresses is a worse failure than sending one email
 * into the void.
 */
export function looksLikeEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

/** The link that goes in the email. Built from lib/origin, like every link. */
export const magicLink = (token: string): string => `${baseUrl()}/auth/callback?token=${encodeURIComponent(token)}`;

// ---------------------------------------------------------------------------
// Cookies
// ---------------------------------------------------------------------------

/**
 * The session cookie.
 *
 * Host-only on purpose: there is no `Domain` attribute, so the browser
 * sends it to this exact host and to nothing else. Adding `Domain=` would
 * hand the session to every subdomain, present and future.
 *
 * `SameSite=Lax` rather than `Strict`, because the sign-in link arrives
 * from an email client and the cookie has to survive that first top-level
 * navigation. `Secure` follows the configured origin, so a local http
 * server still works while production is https-only.
 */
export function sessionCookie(token: string, maxAgeSeconds: number): string {
  const secure = isSecureOrigin() ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}

/** The same cookie, expired. Same attributes, or the browser keeps the old one. */
export function clearedSessionCookie(): string {
  const secure = isSecureOrigin() ? "; Secure" : "";
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

/** Reads our cookie out of a request, ignoring every other one. */
export function readSessionCookie(request: Request): string | null {
  const header = request.headers.get("cookie");
  if (header === null) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== SESSION_COOKIE) continue;
    const value = part.slice(eq + 1).trim();
    return value === "" ? null : value;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Sending the link
// ---------------------------------------------------------------------------

export interface Mailer {
  send(message: { to: string; subject: string; text: string }): Promise<void>;
}

/** The body of the email. One link, one sentence, nothing to decode. */
export function signInEmail(link: string): { subject: string; text: string } {
  return {
    subject: "Your link to Inspect My Lease",
    text: [
      "Here is your sign-in link. It works once, and it expires in 15 minutes.",
      "",
      link,
      "",
      "If you didn't ask for this, you can ignore it. Nothing was created and nobody has your address but us.",
    ].join("\n"),
  };
}

/**
 * The development mailer: prints the link to the server log.
 *
 * It exists so the whole flow runs with no email provider and no keys. It
 * says plainly that nothing was sent, so a log line is never mistaken for a
 * delivered email.
 */
export function createConsoleMailer(log: (msg: string) => void = console.error): Mailer {
  return {
    async send({ to, text }): Promise<void> {
      // The whole body, not a link picked out of it with a pattern: a
      // protocol literal has no business anywhere but lib/origin, and
      // printing the message as written is what a mailer would send anyway.
      log(`\n[no email was sent] message for ${to}:\n${text}\n`);
    },
  };
}

// ---------------------------------------------------------------------------
// In-memory, for tests and for a deployment with no database
// ---------------------------------------------------------------------------

export class MemoryAuth implements AuthStore {
  readonly users = new Map<string, User>();
  readonly tokens = new Map<string, LoginToken>();
  readonly sessions = new Map<string, Session>();

  async createLoginToken(t: LoginToken): Promise<void> {
    this.tokens.set(t.token_hash, { ...t });
  }
  async consumeLoginToken(token_hash: string, now: string): Promise<LoginToken | null> {
    const t = this.tokens.get(token_hash);
    if (t === undefined || t.used_at !== null || t.expires_at <= now) return null;
    t.used_at = now;
    return { ...t };
  }
  async userByEmail(email: string): Promise<User | null> {
    for (const u of this.users.values()) if (u.email === email) return u;
    return null;
  }
  async createUser(u: User): Promise<void> {
    this.users.set(u.user_id, { password_hash: null, ...u });
  }
  async setPassword(user_id: string, password_hash: string): Promise<void> {
    const u = this.users.get(user_id);
    if (u !== undefined) this.users.set(user_id, { ...u, password_hash });
  }
  async createSession(s: Session): Promise<void> {
    this.sessions.set(s.session_hash, { ...s });
  }
  async userForSession(session_hash: string, now: string): Promise<User | null> {
    const s = this.sessions.get(session_hash);
    if (s === undefined || s.expires_at <= now) return null;
    return this.users.get(s.user_id) ?? null;
  }
  async deleteSession(session_hash: string): Promise<void> {
    this.sessions.delete(session_hash);
  }
}
