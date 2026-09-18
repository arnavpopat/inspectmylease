/**
 * ratelimit.ts — per-client sliding window, held in memory.
 *
 * Every analysis spends real money at the model, so this limiter is a cost
 * control before it is a security one. That makes the identity it counts
 * against the whole point: anything the caller can choose for itself is not
 * an identity, it is a free refill.
 *
 * Where the counters live matters as much as what they count. In one
 * process a Map is correct. Spread over serverless instances it is not: each
 * instance keeps its own, and cold starts reset them, so "10 per 10 minutes"
 * quietly becomes ten per instance and the limit stops existing. That is why
 * `RateLimiter` is an interface — see ./ratelimit-postgres.ts for the shared
 * one, which is what a deployment with more than one instance must use.
 *
 * `X-Forwarded-For` is caller-chosen. It becomes trustworthy only where a
 * proxy we run rewrote it, so it is read only when the deployment states how
 * many proxies sit in front, and then only at the position those proxies
 * wrote. With nothing declared, the header is ignored outright and the
 * socket address is the identity. Wrong-but-cheap beats wrong-and-free.
 *
 * The proxy must set `X-Forwarded-For`. `X-Real-IP` is deliberately not read:
 * it carries no chain, so there is no position in it that a hop count can
 * vouch for, and believing it would reopen the hole this file closes.
 */

/** Deployments with nothing in front: the default, and the safe one. */
export const NO_TRUSTED_PROXIES = 0;

/** The bucket for a request whose origin we cannot name at all. */
export const UNKNOWN_CLIENT = "unknown";

export interface RateLimitConfig {
  /** Requests allowed per window. */
  max: number;
  windowMs: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  /** Seconds until a request would be allowed; 0 when allowed. */
  retryAfterSeconds: number;
}

/**
 * Somewhere to count requests. Async because a shared counter is a round
 * trip, and the in-memory one can afford to pretend.
 */
export interface RateLimiter {
  check(key: string): Promise<RateLimitDecision>;
}

/**
 * In-memory, for one process: local development and the Node server.
 *
 * Correct only while there is exactly one of them. Using this behind more
 * than one instance is not a degraded limit, it is no limit.
 */
export class SlidingWindowLimiter implements RateLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(
    private readonly config: RateLimitConfig,
    private readonly now: () => number = Date.now,
  ) {}

  async check(key: string): Promise<RateLimitDecision> {
    const t = this.now();
    const cutoff = t - this.config.windowMs;
    const list = (this.hits.get(key) ?? []).filter((x) => x > cutoff);
    if (list.length >= this.config.max) {
      const oldest = list[0]!;
      this.hits.set(key, list);
      return { allowed: false, remaining: 0, retryAfterSeconds: Math.max(1, Math.ceil((oldest + this.config.windowMs - t) / 1000)) };
    }
    list.push(t);
    this.hits.set(key, list);
    if (this.hits.size > 10_000) this.sweep(cutoff);
    return { allowed: true, remaining: this.config.max - list.length, retryAfterSeconds: 0 };
  }

  private sweep(cutoff: number): void {
    for (const [k, v] of this.hits) {
      const live = v.filter((x) => x > cutoff);
      if (live.length === 0) this.hits.delete(k);
      else this.hits.set(k, live);
    }
  }
}

/**
 * The address this request came from.
 *
 * `trustedProxyHops` is how many proxies of ours stand between the client
 * and this process — 1 behind a single load balancer or CDN, 0 when the
 * server is reached directly. Each proxy appends the address it was
 * contacted from, so with n in front the client sits n places from the right
 * of the chain. Everything to the left of that was written by whoever called
 * us and is not ours to believe.
 *
 * Falls back to the socket address whenever the header cannot be trusted at
 * the declared position: absent, shorter than the chain we were promised, or
 * not an address. A short chain means the request did not come through the
 * full path we configured, which is a misconfiguration or an end-run, and
 * both deserve the same answer.
 */
export function clientIp(request: Request, connectionIp: string | undefined, trustedProxyHops: number = NO_TRUSTED_PROXIES): string {
  const socket = normalizeIp(connectionIp) ?? UNKNOWN_CLIENT;
  if (!Number.isInteger(trustedProxyHops) || trustedProxyHops < 1) return socket;

  const header = request.headers.get("x-forwarded-for");
  if (header === null) return socket;
  const chain = header.split(",").map((s) => s.trim()).filter((s) => s.length > 0);
  if (chain.length < trustedProxyHops) return socket;
  return normalizeIp(chain[chain.length - trustedProxyHops]) ?? socket;
}

/**
 * The bucket an address is counted in.
 *
 * IPv4 counts per address. IPv6 counts per /64, because a single household
 * is handed a /64 or wider and can walk it address by address — at IPv6
 * granularity one customer is effectively unlimited, and each free walk
 * costs us an analysis.
 */
export function rateLimitKey(ip: string): string {
  if (!ip.includes(":")) return ip;
  const groups = expandIpv6(ip);
  if (groups === null) return ip;
  return `${groups.slice(0, 4).join(":")}::/64`;
}

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
/**
 * Shape and charset only, not RFC 4291. The job here is to keep junk out of
 * a bucket key and out of a log line; a malformed-but-plausible address
 * costs nothing, because it can only ever be a bucket of its own.
 */
const IPV6 = /^[0-9a-f:]{2,45}$/;

/**
 * An address in one canonical form, or null when it is not one.
 *
 * Ports, brackets and zone ids are stripped, and an IPv4-mapped IPv6 address
 * becomes its IPv4 form, so that `::ffff:203.0.113.1` and `203.0.113.1` —
 * the same caller, seen through different sockets — share one bucket rather
 * than getting one allowance each.
 */
export function normalizeIp(value: string | undefined): string | null {
  if (value === undefined) return null;
  let s = value.trim().toLowerCase();
  if (s === "") return null;

  // [::1]:443 and [::1] — the bracket form exists to hold a port.
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(s);
  if (bracketed !== null) s = bracketed[1]!;
  // 203.0.113.1:443 — a port is only unambiguous on IPv4, where the rest
  // of the address has no colons of its own.
  else if (s.split(":").length === 2 && s.includes(".")) s = s.slice(0, s.indexOf(":"));

  // %eth0 — scope is about the local link, never about who is calling.
  const zone = s.indexOf("%");
  if (zone !== -1) s = s.slice(0, zone);

  // Node reports an IPv4 client on a dual-stack socket this way.
  if (s.startsWith("::ffff:") && IPV4.test(s.slice(7))) s = s.slice(7);

  const v4 = IPV4.exec(s);
  if (v4 !== null) return v4.slice(1).every((o) => Number(o) <= 255 && (o === "0" || !o.startsWith("0"))) ? s : null;
  return s.includes(":") && IPV6.test(s) && expandIpv6(s) !== null ? s : null;
}

/** The eight groups of an IPv6 address, `::` filled out, or null if malformed. */
function expandIpv6(ip: string): string[] | null {
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] === "" ? [] : halves[0]!.split(":");
  const tail = halves[1] === undefined || halves[1] === "" ? [] : halves[1].split(":");
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 && fill < 1) return null; // `::` stands for at least one group
  const groups = halves.length === 1 ? head : [...head, ...Array<string>(fill).fill("0"), ...tail];
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => g.replace(/^0+(?=.)/, ""));
}
