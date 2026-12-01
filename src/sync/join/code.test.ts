import { describe, expect, it } from "vitest";

import { parseDeviceKey, parseRelay } from "../../device/index.ts";
import { requireValue } from "../../merge/test-data.ts";
import { read, write } from "./code.ts";

const key = requireValue(parseDeviceKey("0123456789abcdef".repeat(4)), "key");
const secret = Uint8Array.from({ length: 16 }, (_, index) => index);

/**
 * A code of version 1 for `key` and `secret` with these bytes as its relay, written by a base32
 * encoder of the test's own (RFC 4648), apart from the one under test.
 */
function encodeCode(relay: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const keyBytes = Uint8Array.from(key.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16));
  const bits = [1, ...keyBytes, ...secret, ...relay]
    .map((byte) => byte.toString(2).padStart(8, "0"))
    .join("");
  const padded = bits.padEnd(Math.ceil(bits.length / 5) * 5, "0");
  return (padded.match(/.{5}/gu) ?? [])
    .map((group) => alphabet[Number.parseInt(group, 2)])
    .join("");
}

describe("the code a new device joins with", () => {
  it("is 79 characters of base32 for the app's own relay, and reads back", () => {
    const code = write({ key, secret, relay: undefined });
    expect(code).toMatch(/^[A-Z2-7]{79}$/u);
    expect(read(code)).toEqual({ key, secret, relay: undefined });
  });

  it("carries another relay when there is one", () => {
    const relay = requireValue(parseRelay("https://relay.example/"), "relay");
    const code = write({ key, secret, relay });
    expect(code.length).toBeGreaterThan(79);
    expect(read(code)).toEqual({ key, secret, relay });
  });

  it("reads a pasted code with spaces, line breaks and small letters", () => {
    const code = write({ key, secret, relay: undefined });
    const pasted = ` ${code.slice(0, 40).toLowerCase()}\n${code.slice(40)} `;
    expect(read(pasted)).toEqual({ key, secret, relay: undefined });
  });

  it("refuses what isn't a code, and names one from a newer app", () => {
    const code = write({ key, secret, relay: undefined });
    expect(read("")).toBe("invalid-code");
    expect(read(code.slice(0, 70))).toBe("invalid-code");
    expect(read(code.replace(/^./u, "1"))).toBe("invalid-code");
    // The version's byte is the first: "AE" starts a code of version 1, "AI" one of version 2.
    expect(read(code.replace(/^AE/u, "AI"))).toBe("newer-version");
    // Version 0 isn't one: "AA" starts a code of version 0.
    expect(read(code.replace(/^AE/u, "AA"))).toBe("invalid-code");
  });

  it("refuses a code written another way than the one way it's written", () => {
    const code = write({ key, secret, relay: undefined });
    // 49 bytes are 392 bits, so the last character carries 2 of them and 3 bits of filling: with
    // this key and secret it's "Y" (11000), and "Z" (11001) sets a filling bit.
    expect(code.at(-1)).toBe("Y");
    expect(read(`${code.slice(0, -1)}Z`)).toBe("invalid-code");
    expect(read(`${code}A`)).toBe("invalid-code");
  });

  it("refuses a relay that isn't UTF-8, or isn't a relay's URL", () => {
    expect(read(encodeCode(new Uint8Array([0xff, 0xfe])))).toBe("invalid-code");
    expect(read(encodeCode(new TextEncoder().encode("not a relay")))).toBe("invalid-code");
    expect(read(encodeCode(new TextEncoder().encode("https://relay.example/")))).toEqual({
      key,
      secret,
      relay: "https://relay.example/",
    });
  });

  it("writes only a secret of 16 bytes", () => {
    expect(() => write({ key, secret: new Uint8Array(15), relay: undefined })).toThrow(RangeError);
  });
});
