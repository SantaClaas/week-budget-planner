import { describe, expect, it } from "vitest";

import {
  checkRepository,
  findMismatches,
  listDependencies,
  listReasoned,
} from "./check-dependencies.ts";

describe("the reasons for the dependencies", () => {
  it("reads the package each row is for, and nothing else", () => {
    const markdown = [
      "| Package | Why |",
      "| --- | --- |",
      "| `vite` | The build. |",
      "| `@solidjs/web` | Solid's DOM. |",
      "A paragraph naming `knip`.",
    ].join("\n");
    expect(listReasoned(markdown)).toEqual(["vite", "@solidjs/web"]);
  });

  it("lists the dependencies and the development dependencies", () => {
    const manifest = { dependencies: { a: "1.0.0" }, devDependencies: { b: "2.0.0" }, scripts: {} };
    expect(listDependencies(manifest)).toEqual(["a", "b"]);
    expect(listDependencies({ name: "none" })).toEqual([]);
  });

  it("finds a package without a reason and a reason without a package", () => {
    expect(findMismatches(["a", "b"], ["b", "c"])).toEqual([
      { name: "a", problem: "no reason" },
      { name: "c", problem: "not a dependency" },
    ]);
  });

  it("finds every dependency's reason in docs/DEPENDENCIES.md (run pnpm dependencies)", () => {
    expect(checkRepository()).toEqual([]);
  });
});
