import { describe, expect, it } from "vitest";

import testVectors from "../../crates/protocol/test-vectors.json" with { type: "json" };
import { FORMAT_VERSION, convertPlan, takeSnapshot } from "../merge/index.ts";
import { createEmptyPlan } from "../plan/index.ts";
import { PROTOCOL_VERSION, parseMessage } from "./message.ts";

const groupId = "0123456789abcdef0123456789abcdef";
const emptyChange = takeSnapshot(convertPlan(createEmptyPlan()));

describe("parsing protocol messages", () => {
  it("parses valid Hello, Rows, Have and Refused messages", () => {
    expect(
      parseMessage({
        type: "hello",
        version: PROTOCOL_VERSION,
        groupId,
        counter: 4,
        received: 2,
      }),
    ).toEqual({
      type: "hello",
      version: PROTOCOL_VERSION,
      groupId,
      counter: 4,
      received: 2,
    });

    expect(parseMessage({ type: "rows", change: emptyChange, upTo: 7 })).toEqual({
      type: "rows",
      change: emptyChange,
      upTo: 7,
    });

    expect(parseMessage({ type: "have", received: 7 })).toEqual({
      type: "have",
      received: 7,
    });

    expect(parseMessage({ type: "refused", reason: "not-in-group" })).toEqual({
      type: "refused",
      reason: "not-in-group",
    });
    expect(parseMessage({ type: "refused", reason: "newer-version" })).toEqual({
      type: "refused",
      reason: "newer-version",
    });
  });

  it("reports newer-version for a newer Hello even if its shape changed", () => {
    expect(
      parseMessage({
        type: "hello",
        version: PROTOCOL_VERSION + 1,
        extraFieldFromFuture: true,
      }),
    ).toBe("newer-version");
  });

  it("reports newer-version for a Rows message with a newer change format", () => {
    expect(
      parseMessage({
        type: "rows",
        change: { version: FORMAT_VERSION + 1, future: true },
        upTo: 1,
      }),
    ).toBe("newer-version");
  });

  it("refuses malformed messages, unknown fields and out-of-range counters", () => {
    expect(parseMessage(null)).toBe("not-a-message");
    expect(parseMessage([])).toBe("not-a-message");
    expect(parseMessage({ type: "unknown" })).toBe("not-a-message");

    // Hello checks
    expect(parseMessage({ type: "hello", version: 0, groupId, counter: 0, received: 0 })).toBe(
      "not-a-message",
    );
    expect(parseMessage({ type: "hello", version: 1.5, groupId, counter: 0, received: 0 })).toBe(
      "not-a-message",
    );
    expect(parseMessage({ type: "hello", version: PROTOCOL_VERSION, groupId, counter: 0 })).toBe(
      "not-a-message",
    );
    expect(
      parseMessage({
        type: "hello",
        version: PROTOCOL_VERSION,
        groupId,
        counter: 0,
        received: 0,
        extra: 1,
      }),
    ).toBe("not-a-message");
    expect(
      parseMessage({
        type: "hello",
        version: PROTOCOL_VERSION,
        groupId: "bad",
        counter: 0,
        received: 0,
      }),
    ).toBe("invalid-group");
    expect(
      parseMessage({
        type: "hello",
        version: PROTOCOL_VERSION,
        groupId,
        counter: -1,
        received: 0,
      }),
    ).toBe("invalid-counter");
    expect(
      parseMessage({
        type: "hello",
        version: PROTOCOL_VERSION,
        groupId,
        counter: "1",
        received: 0,
      }),
    ).toBe("invalid-counter");
    expect(
      parseMessage({
        type: "hello",
        version: PROTOCOL_VERSION,
        groupId,
        counter: 0,
        received: 1.5,
      }),
    ).toBe("invalid-counter");

    // Rows checks
    expect(parseMessage({ type: "rows", change: emptyChange })).toBe("not-a-message");
    expect(parseMessage({ type: "rows", change: { version: 1 }, upTo: 1 })).toBe("not-a-change");
    expect(parseMessage({ type: "rows", change: emptyChange, upTo: -1 })).toBe("invalid-counter");
    expect(parseMessage({ type: "rows", change: emptyChange, upTo: "1" })).toBe("invalid-counter");

    // Have checks
    expect(parseMessage({ type: "have" })).toBe("not-a-message");
    expect(parseMessage({ type: "have", received: 1, extra: true })).toBe("not-a-message");
    expect(parseMessage({ type: "have", received: -1 })).toBe("invalid-counter");

    // Refused checks
    expect(parseMessage({ type: "refused" })).toBe("not-a-message");
    expect(parseMessage({ type: "refused", reason: "other" })).toBe("invalid-reason");
    expect(parseMessage({ type: "refused", reason: "not-in-group", extra: 1 })).toBe(
      "not-a-message",
    );
  });
});

describe("parsing the join messages", () => {
  const join = {
    type: "join",
    version: PROTOCOL_VERSION,
    name: "Firefox on Linux",
    relay: "https://relay.example/",
    proof: "ab".repeat(32),
  };

  it("reports newer-version for a Join from a newer protocol, whatever its shape", () => {
    expect(parseMessage({ type: "join", version: PROTOCOL_VERSION + 1, extra: true })).toBe(
      "newer-version",
    );
  });

  it("refuses a Join with a field missing or extra, a bad device or a bad proof", () => {
    expect(parseMessage({ ...join, extra: 1 })).toBe("not-a-message");
    expect(parseMessage({ ...join, version: 0 })).toBe("not-a-message");
    expect(parseMessage({ ...join, name: " Firefox" })).toBe("invalid-device");
    expect(parseMessage({ ...join, relay: "relay.example" })).toBe("invalid-device");
    expect(parseMessage({ ...join, proof: "ab".repeat(31) })).toBe("not-a-message");
    expect(parseMessage({ ...join, proof: "AB".repeat(32) })).toBe("not-a-message");
    expect(parseMessage({ ...join, proof: `${"ab".repeat(32)}0` })).toBe("not-a-message");
  });

  it("refuses an Admitted without a group's id, and a Declined with an unknown reason", () => {
    expect(parseMessage({ type: "admitted", groupId: "group" })).toBe("invalid-group");
    expect(parseMessage({ type: "admitted", groupId, extra: 1 })).toBe("not-a-message");
    expect(parseMessage({ type: "declined", reason: "busy" })).toBe("invalid-reason");
    expect(parseMessage({ type: "declined" })).toBe("not-a-message");
  });
});

describe("the protocol's test vectors", () => {
  // The messages crates/protocol encodes to exact bytes and decodes back (see The envelope in
  // docs/spec/sync.md). Each is one the app accepts as it is, so the codec and the app's strict
  // check agree on every field.
  it.each(testVectors.valid.map((vector) => [vector.name, vector.message] as const))(
    "accepts the vector %s unchanged",
    (_name, message) => {
      expect(parseMessage(message)).toEqual(message);
    },
  );
});
