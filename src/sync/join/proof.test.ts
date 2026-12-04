import { describe, expect, it } from "vitest";

import { parseDeviceKey } from "../../device/index.ts";
import { requireValue } from "../../merge/test-data.ts";
import { compare, parseProof, sign, verify } from "./proof.ts";

const inviting = requireValue(parseDeviceKey("0123456789abcdef".repeat(4)), "key");
const joining = requireValue(parseDeviceKey("fedcba9876543210".repeat(4)), "key");
const secret = Uint8Array.from({ length: 16 }, (_, index) => index);
// Computed with Python's hmac and hashlib, apart from the code under test:
// hmac.new(secret, b"week-budget-planner join 1" + inviting + joining, hashlib.sha256)
const TEXT = "5ffd29b1b66912913f9d509fac1cd43adc1505d7749d3a34430178a6a6b0b311";
const PROOF = requireValue(parseProof(TEXT), "proof");

describe("parsing a proof", () => {
  it("takes 64 lowercase hexadecimal digits", () => {
    expect(parseProof(TEXT)).toBe(TEXT);
  });

  it("refuses a proof that is shorter, longer, upper case, not hexadecimal or not text", () => {
    expect(parseProof(TEXT.slice(1))).toBeUndefined();
    expect(parseProof(`${TEXT}0`)).toBeUndefined();
    expect(parseProof(TEXT.toUpperCase())).toBeUndefined();
    expect(parseProof(`${TEXT.slice(1)}g`)).toBeUndefined();
    expect(parseProof(` ${TEXT.slice(1)}`)).toBeUndefined();
    expect(parseProof(42)).toBeUndefined();
  });
});

describe("joining's proof", () => {
  it("is the HMAC the spec writes down", async () => {
    expect(await sign(secret, { inviting, joining })).toBe(PROOF);
  });

  it("checks a proof for the same secret and keys", async () => {
    expect(await verify(secret, { inviting, joining }, PROOF)).toBe(true);
  });

  it("refuses a proof made with another secret, for other keys, or with the roles swapped", async () => {
    const other = Uint8Array.from({ length: 16 }, () => 7);
    expect(await verify(other, { inviting, joining }, PROOF)).toBe(false);
    const stranger = requireValue(parseDeviceKey("ab".repeat(32)), "key");
    expect(await verify(secret, { inviting, joining: stranger }, PROOF)).toBe(false);
    expect(await verify(secret, { inviting: joining, joining: inviting }, PROOF)).toBe(false);
  });
});

describe("the comparison digits", () => {
  it("is six digits from SHA-256 over the label and both keys", async () => {
    // int.from_bytes(hashlib.sha256(b"week-budget-planner compare 1" + inviting + joining)
    //   .digest()[:4], "big") % 1_000_000
    expect(await compare({ inviting, joining })).toBe("195 071");
  });

  it("differs for another joining device", async () => {
    const stranger = requireValue(parseDeviceKey("ab".repeat(32)), "key");
    expect(await compare({ inviting, joining: stranger })).not.toBe("195 071");
  });
});
