/**
 * password.ts — storing and checking passwords.
 *
 * scrypt, from node's own crypto, with a random salt per account. No
 * dependency, and the parameters are stored alongside each hash so they can
 * be raised later without invalidating everybody's password: an old hash
 * still verifies against its own cost, and is rewritten on next sign-in.
 *
 * The rules on what people may choose follow current NIST guidance rather
 * than the folklore: length is what matters, composition rules are not, and
 * a short password with a symbol in it is not safer than a long plain one.
 * Our readers are often older and typing on a phone. Making them invent
 * "P@ssw0rd!" helps nobody.
 */

import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCb) as (password: string, salt: Buffer, keylen: number, options: { N: number; r: number; p: number; maxmem: number }) => Promise<Buffer>;

/** Cost parameters for new hashes. Raise N over time; old hashes keep theirs. */
const PARAMS = { N: 2 ** 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 };
const KEYLEN = 32;
const SALT_BYTES = 16;

/** Shortest password we accept. Length is the only rule that earns its place. */
export const MIN_PASSWORD_LENGTH = 10;

/**
 * Longest we accept.
 *
 * Not a security limit: it stops a megabyte of text being handed to a
 * deliberately slow hash function, which is how a login route becomes a way
 * to exhaust the server.
 */
export const MAX_PASSWORD_LENGTH = 200;

/**
 * Passwords common enough that a stranger would try them.
 *
 * A short list on purpose. It catches the handful that show up in every
 * breach corpus without pretending to be a real blocklist, and without
 * turning account creation into a guessing game.
 */
const TOO_COMMON = new Set([
  "password", "password1", "password12", "password123", "password1234",
  "12345678", "123456789", "1234567890", "qwertyuiop", "1234567891",
  "letmein123", "iloveyou123", "welcome123", "admin12345", "qwerty12345",
  "passw0rd123", "myleaseisgood", "inspectmylease",
]);

export interface PasswordProblem {
  code: "too_short" | "too_long" | "too_common" | "contains_email";
  message: string;
}

/**
 * Whether a password may be used, and why not if it may not.
 *
 * The messages say what to do rather than what went wrong, because the
 * person reading them is trying to get into their own account.
 */
export function checkPassword(password: string, email: string): PasswordProblem | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return { code: "too_short", message: `Please use at least ${MIN_PASSWORD_LENGTH} characters. A few ordinary words together works well and is easy to remember.` };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return { code: "too_long", message: `That's longer than ${MAX_PASSWORD_LENGTH} characters. Please shorten it.` };
  }
  const lower = password.toLowerCase();
  if (TOO_COMMON.has(lower)) {
    return { code: "too_common", message: "That's one of the most commonly used passwords, so it isn't safe. Please pick something else." };
  }
  const localPart = email.split("@")[0]?.toLowerCase() ?? "";
  if (localPart.length >= 4 && lower.includes(localPart)) {
    return { code: "contains_email", message: "Please don't use your email address as your password. Anyone who knows the address would try it first." };
  }
  return null;
}

/**
 * Hashes a password for storage.
 *
 * The returned string carries its own parameters, so verifying never has to
 * guess what settings were used when it was written.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const derived = await scrypt(password, salt, KEYLEN, PARAMS);
  return ["scrypt", PARAMS.N, PARAMS.r, PARAMS.p, salt.toString("base64url"), derived.toString("base64url")].join("$");
}

/**
 * Checks a password against a stored hash.
 *
 * Returns false rather than throwing on a malformed or unknown hash: a
 * corrupted row should refuse a login, not crash the route.
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p)) return false;
  if (password.length > MAX_PASSWORD_LENGTH) return false;

  let expected: Buffer;
  let salt: Buffer;
  try {
    salt = Buffer.from(parts[4]!, "base64url");
    expected = Buffer.from(parts[5]!, "base64url");
  } catch {
    return false;
  }
  if (expected.length === 0 || salt.length === 0) return false;

  try {
    const derived = await scrypt(password, salt, expected.length, { N, r, p, maxmem: PARAMS.maxmem });
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/**
 * Burns roughly the same time as a real check, for an address with no
 * account.
 *
 * Without this, "no such user" returns instantly and "wrong password"
 * returns slowly, and the difference tells a stranger which addresses are
 * registered. The answer and the timing both have to be the same.
 */
export async function fakeVerify(password: string): Promise<false> {
  await scrypt(password.slice(0, MAX_PASSWORD_LENGTH), Buffer.alloc(SALT_BYTES, 7), KEYLEN, PARAMS).catch(() => Buffer.alloc(0));
  return false;
}

/** Whether a stored hash was made with weaker settings than we now use. */
export function needsRehash(stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return true;
  return Number(parts[1]) < PARAMS.N;
}

// ---------------------------------------------------------------------------
// The seam
// ---------------------------------------------------------------------------

/**
 * How passwords are checked and stored.
 *
 * Behind an interface because we are not going to keep doing this ourselves.
 * Supabase Auth takes passwords over at the migration (decided 2026-09-17),
 * and the point of the seam is that the handover touches one wiring line
 * rather than four route handlers.
 *
 * Until then `scryptPasswordAuth()` is the implementation and nothing about
 * signing in changes. Afterwards this can either be a Supabase-backed
 * implementation or absent entirely — absent means the password routes
 * refuse and emailed links carry every sign-in, which is a working product
 * rather than a broken one.
 */
export interface PasswordAuth {
  /** A complaint about a proposed password, or null when it is acceptable. */
  check(password: string, email: string): PasswordProblem | null;
  hash(password: string): Promise<string>;
  verify(password: string, stored: string): Promise<boolean>;
  /** Whether a stored hash was made with weaker settings than we now use. */
  needsRehash(stored: string): boolean;
  /**
   * The same work a real verify costs, for an address with no account.
   * Without it, how long this route takes answers "does this person have an
   * account here", which is not ours to tell.
   */
  fakeVerify(password: string): Promise<void>;
}

/** Passwords hashed here, with scrypt. The only implementation today. */
export function scryptPasswordAuth(): PasswordAuth {
  return {
    check: checkPassword,
    hash: hashPassword,
    verify: verifyPassword,
    needsRehash,
    fakeVerify: async (password) => {
      await fakeVerify(password);
    },
  };
}
