import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { empty } from "../device/vault.ts";
import { create, keep, load, parseGroupId } from "./group.ts";

beforeEach(() => {
  // A new, empty vault for each test.
  vi.stubGlobal("indexedDB", new IDBFactory());
});

describe("group id", () => {
  it("accepts 32 lowercase hexadecimal digits", () => {
    const valid = "0123456789abcdef0123456789abcdef";
    expect(parseGroupId(valid)).toBe(valid);
  });

  it("refuses wrong lengths, uppercase, non-hex characters and non-strings", () => {
    expect(parseGroupId("")).toBeUndefined();
    expect(parseGroupId("a".repeat(31))).toBeUndefined();
    expect(parseGroupId("a".repeat(33))).toBeUndefined();
    expect(parseGroupId("A".repeat(32))).toBeUndefined();
    expect(parseGroupId(`${"a".repeat(31)}g`)).toBeUndefined();
    expect(parseGroupId(123)).toBeUndefined();
    expect(parseGroupId(null)).toBeUndefined();
    expect(parseGroupId({ toString: () => "0123456789abcdef0123456789abcdef" })).toBeUndefined();
  });
});

describe("the group this device syncs in", () => {
  it("makes a new id of 32 lowercase hexadecimal digits, a different one each time", () => {
    const first = create();
    expect(parseGroupId(first)).toBe(first);
    expect(create()).not.toBe(first);
  });

  it("is none until it's kept, then the one kept, and none again once the vault is emptied", async () => {
    expect(await load()).toBeUndefined();
    const groupId = create();
    expect(await keep(groupId)).toBe("kept");
    expect(await load()).toBe(groupId);

    expect(await empty()).toBe("emptied");
    expect(await load()).toBeUndefined();
  });
});
