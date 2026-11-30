import { describe, expect, it } from "vitest";

import { sanitize as sanitizeActivityId } from "./activity/id.ts";
import { sanitize as sanitizeBlockId } from "./block/id.ts";
import { randomIds } from "./index.ts";

describe("id", () => {
  it("creates 12-character ids without lookalike characters", () => {
    const ids = [
      ...Array.from({ length: 100 }, randomIds.createActivityId),
      ...Array.from({ length: 100 }, randomIds.createBlockId),
    ];
    for (const id of ids) expect(id).toMatch(/^[6789BCDFGHJKLMNPQRTWbcdfghjkmnpqrtwz]{12}$/u);

    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each([
    ["an activity id", sanitizeActivityId],
    ["a block id", sanitizeBlockId],
  ])("keeps %s of 1 to 40 characters and refuses any other", (_, sanitize) => {
    expect(sanitize("x")).toBe("x");
    expect(sanitize("x".repeat(40))).toBe("x".repeat(40));
    expect(sanitize("")).toBeUndefined();
    expect(sanitize("x".repeat(41))).toBeUndefined();
    // Counted as code points, as the database's length() counts them.
    expect(sanitize("🦊".repeat(40))).toBe("🦊".repeat(40));
    expect(sanitize("🦊".repeat(41))).toBeUndefined();
  });
});
