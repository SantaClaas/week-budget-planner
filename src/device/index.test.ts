import { describe, expect, it } from "vitest";

import {
  nameBrowser,
  parseDeviceKey,
  parseDeviceName,
  parseMembership,
  parseRelay,
} from "./index.ts";

describe("a device's key", () => {
  it("is 64 lowercase hexadecimal digits, as iroh writes a node id", () => {
    const key = "0123456789abcdef".repeat(4);
    expect(parseDeviceKey(key)).toBe(key);
    expect(parseDeviceKey(key.toUpperCase())).toBeUndefined();
    expect(parseDeviceKey(key.slice(1))).toBeUndefined();
    expect(parseDeviceKey(`${key}0`)).toBeUndefined();
    expect(parseDeviceKey(64)).toBeUndefined();
  });
});

describe("a relay", () => {
  it.each(["https://relay.example/", "http://localhost:8080/relay", "https://relay.example/?a=1"])(
    "accepts %s",
    (relay) => {
      expect(parseRelay(relay)).toBe(relay);
    },
  );

  it.each([
    "https://relay.example",
    "HTTPS://relay.example/",
    "wss://relay.example/",
    "relay.example",
    "",
    `https://relay.example/${"x".repeat(179)}`,
  ])("refuses %j", (relay) => {
    expect(parseRelay(relay)).toBeUndefined();
  });

  it("keeps a URL of exactly 200 characters", () => {
    const relay = `https://relay.example/${"x".repeat(178)}`;
    expect(relay).toHaveLength(200);
    expect(parseRelay(relay)).toBe(relay);
  });
});

describe("a device's name", () => {
  it("is trimmed and 1 to 60 code points long", () => {
    expect(parseDeviceName("Firefox on Linux")).toBe("Firefox on Linux");
    expect(parseDeviceName("🦊".repeat(60))).toBe("🦊".repeat(60));
    expect(parseDeviceName("🦊".repeat(61))).toBeUndefined();
    expect(parseDeviceName("")).toBeUndefined();
    expect(parseDeviceName(" Phone")).toBeUndefined();
    expect(parseDeviceName("Phone\u0085")).toBeUndefined();
    expect(parseDeviceName("\uFEFFPhone")).toBe("\uFEFFPhone");
    expect(parseDeviceName(null)).toBeUndefined();
  });
});

describe("a membership", () => {
  it("has a known status, and no proof until the passkey guard comes", () => {
    expect(parseMembership("member", null)).toEqual({ status: "member", proof: null });
    expect(parseMembership("removed", null)).toEqual({ status: "removed", proof: null });
    expect(parseMembership("temporary", null)).toEqual({ status: "temporary", proof: null });
    expect(parseMembership("admin", null)).toBeUndefined();
    expect(parseMembership("member", "signature")).toBeUndefined();
    expect(parseMembership("member", "")).toBeUndefined();
  });
});

describe("a device's first name", () => {
  it.each([
    ["Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", "Firefox on Linux"],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0",
      "Edge on Windows",
    ],
    [
      "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36",
      "Chrome on Android",
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
      "Safari on iPhone",
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15",
      "Safari on macOS",
    ],
    ["something else", "Browser"],
  ])("names %s %s", (userAgent, name) => {
    expect(nameBrowser(userAgent)).toBe(name);
    expect(parseDeviceName(nameBrowser(userAgent))).toBe(name);
  });
});
