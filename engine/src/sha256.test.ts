import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { flagId, normalizeExcerptForId, sha256Hex, utf8Bytes } from "./sha256";

describe("sha256Hex", () => {
  it("matches known vectors", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("agrees with node:crypto on arbitrary unicode strings, including block-boundary lengths", () => {
    fc.assert(
      fc.property(fc.string({ unit: "grapheme", maxLength: 300 }), (s) => {
        expect(sha256Hex(s)).toBe(createHash("sha256").update(s, "utf8").digest("hex"));
      }),
      { numRuns: 300 },
    );
    for (const len of [55, 56, 63, 64, 65, 119, 120, 128]) {
      const s = "a".repeat(len);
      expect(sha256Hex(s)).toBe(createHash("sha256").update(s).digest("hex"));
    }
  });

  it("utf8Bytes matches Buffer encoding", () => {
    fc.assert(
      fc.property(fc.string({ unit: "grapheme", maxLength: 50 }), (s) => {
        expect(Array.from(utf8Bytes(s))).toEqual(Array.from(Buffer.from(s, "utf8")));
      }),
    );
  });
});

describe("flagId (§0.5)", () => {
  it("is 16 hex chars and insensitive to whitespace, case, and ellipses in the excerpt", () => {
    const a = flagId("IND_DEFEND_UNCAPPED", "Tenant shall defend Landlord.");
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(flagId("IND_DEFEND_UNCAPPED", "…tenant  shall\ndefend landlord.…")).toBe(a);
    expect(flagId("IND_BROAD_SCOPE", "Tenant shall defend Landlord.")).not.toBe(a);
  });
  it("normalizeExcerptForId strips ellipses and collapses whitespace", () => {
    expect(normalizeExcerptForId("…A  B\n c…")).toBe("a b c");
  });
});
