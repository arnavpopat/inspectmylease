/**
 * Who a request is counted as.
 *
 * The limiter is a budget control — every analysis it lets through is a
 * model call we pay for — so these are the tests that stop someone giving
 * themselves an unlimited allowance by typing a header.
 */
import { describe, expect, it } from "vitest";
import { UNKNOWN_CLIENT, clientIp, normalizeIp, rateLimitKey } from "../src/ratelimit";

const BASE = "http://test.local";
const req = (xff?: string): Request => new Request(BASE, xff === undefined ? {} : { headers: { "x-forwarded-for": xff } });

describe("clientIp with no proxy declared", () => {
  it("is the socket address, whatever the caller sends", () => {
    expect(clientIp(req("198.51.100.7"), "10.0.0.1")).toBe("10.0.0.1");
    expect(clientIp(req("198.51.100.7, 10.0.0.1"), "10.0.0.1")).toBe("10.0.0.1");
    expect(clientIp(req(), "10.0.0.1")).toBe("10.0.0.1");
  });

  it("names the request unknown when there is no socket address either", () => {
    expect(clientIp(req("198.51.100.7"), undefined)).toBe(UNKNOWN_CLIENT);
    expect(clientIp(req(), "")).toBe(UNKNOWN_CLIENT);
  });
});

describe("clientIp behind declared proxies", () => {
  it("takes the entry our own proxies wrote, counting from the right", () => {
    // client -> ours -> us
    expect(clientIp(req("198.51.100.7"), "10.0.0.1", 1)).toBe("198.51.100.7");
    expect(clientIp(req("spoof, 198.51.100.7"), "10.0.0.1", 1)).toBe("198.51.100.7");
    // client -> ours -> ours -> us: the second proxy appended the first.
    expect(clientIp(req("198.51.100.7, 10.0.0.9"), "10.0.0.1", 2)).toBe("198.51.100.7");
    expect(clientIp(req("spoof, 198.51.100.7, 10.0.0.9"), "10.0.0.1", 2)).toBe("198.51.100.7");
  });

  it("tolerates the spacing real proxies produce", () => {
    expect(clientIp(req(" 1.2.3.4 ,  5.6.7.8 "), "9.9.9.9", 2)).toBe("1.2.3.4");
    expect(clientIp(req("1.2.3.4,,5.6.7.8"), "9.9.9.9", 2)).toBe("1.2.3.4");
  });

  it("falls back to the socket when the chain is short, absent or not an address", () => {
    expect(clientIp(req(), "10.0.0.1", 1)).toBe("10.0.0.1");
    expect(clientIp(req("198.51.100.7"), "10.0.0.1", 2)).toBe("10.0.0.1");
    expect(clientIp(req("   "), "10.0.0.1", 1)).toBe("10.0.0.1");
    expect(clientIp(req("not-an-address"), "10.0.0.1", 1)).toBe("10.0.0.1");
    expect(clientIp(req("999.1.1.1"), "10.0.0.1", 1)).toBe("10.0.0.1");
  });

  it("ignores a hop count that is not a whole number of proxies", () => {
    for (const hops of [0, -1, 1.5, Number.NaN]) {
      expect(clientIp(req("198.51.100.7"), "10.0.0.1", hops)).toBe("10.0.0.1");
    }
  });

  it("never reads X-Real-IP, which no hop count can vouch for", () => {
    const r = new Request(BASE, { headers: { "x-real-ip": "198.51.100.7" } });
    expect(clientIp(r, "10.0.0.1")).toBe("10.0.0.1");
    expect(clientIp(r, "10.0.0.1", 1)).toBe("10.0.0.1");
  });
});

describe("normalizeIp", () => {
  it("gives one caller one spelling", () => {
    // A dual-stack socket reports an IPv4 client this way; both forms are
    // the same person and must not get an allowance each.
    expect(normalizeIp("::ffff:203.0.113.1")).toBe("203.0.113.1");
    expect(normalizeIp("203.0.113.1:443")).toBe("203.0.113.1");
    expect(normalizeIp("[2001:db8::1]:443")).toBe("2001:db8::1");
    expect(normalizeIp("[2001:db8::1]")).toBe("2001:db8::1");
    expect(normalizeIp("2001:DB8::1")).toBe("2001:db8::1");
    expect(normalizeIp("fe80::1%eth0")).toBe("fe80::1");
    expect(normalizeIp("  203.0.113.1  ")).toBe("203.0.113.1");
  });

  it("refuses anything that is not an address", () => {
    for (const bad of ["", "   ", undefined, "not-an-address", "1.2.3", "1.2.3.4.5", "256.1.1.1", "01.2.3.4", "2001:db8::1::2", "zzzz::1", "1:2:3:4:5:6:7", "<script>", "1.2.3.4 5.6.7.8"]) {
      expect(normalizeIp(bad), `${String(bad)} should not be an address`).toBeNull();
    }
  });
});

describe("rateLimitKey", () => {
  it("counts IPv4 per address", () => {
    expect(rateLimitKey("203.0.113.1")).toBe("203.0.113.1");
    expect(rateLimitKey("203.0.113.2")).not.toBe(rateLimitKey("203.0.113.1"));
  });

  it("counts IPv6 per /64, because a household is handed the whole /64", () => {
    const one = rateLimitKey("2001:db8:1:2::1");
    expect(one).toBe(rateLimitKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd"));
    expect(one).not.toBe(rateLimitKey("2001:db8:1:3::1"));
    // Written out in full, it is still the same /64.
    expect(one).toBe(rateLimitKey("2001:0db8:0001:0002:0000:0000:0000:0001"));
  });

  it("keeps an unparseable key to itself rather than merging buckets", () => {
    expect(rateLimitKey(UNKNOWN_CLIENT)).toBe(UNKNOWN_CLIENT);
    expect(rateLimitKey("::")).not.toBe(rateLimitKey("2001:db8:1:2::1"));
  });
});
