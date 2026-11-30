import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { build, parse } from "./build-look.ts";

describe("the look's library", () => {
  it("is written in src/plan/activity/library.ts as look.json gives it now (run pnpm look)", () => {
    const written = readFileSync(
      new URL("../src/plan/activity/library.ts", import.meta.url),
      "utf8",
    );
    expect(written).toBe(build());
  });

  it("refuses a look.json that isn't a palette and shapes", () => {
    expect(() => parse("[]")).toThrow("isn't an object");
    expect(() => parse('{ "palette": [{ "hue": "255" }], "shapes": [] }')).toThrow(
      "needs a palette",
    );
    expect(() => parse('{ "palette": [], "shapes": [1] }')).toThrow("needs a palette");
  });
});
