import { describe, expect, it } from "vitest";

import { parseDeviceKey, parseRelay } from "../../device/index.ts";
import { requireValue } from "../../merge/test-data.ts";
import { read, write } from "./code.ts";

const key = requireValue(parseDeviceKey("0123456789abcdef".repeat(4)), "key");
const secret = Uint8Array.from({ length: 16 }, (_, index) => index);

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
  });
});
