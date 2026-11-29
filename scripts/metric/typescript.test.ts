import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { measureTypeScript } from "./typescript.ts";

const APP_CODE = `// Leading comment does not count.
export function evaluate(a: boolean, b: boolean, c: boolean, items: number[]): number {
  /* Multi-line

     comment ignored */
  const doubled = items.map((item) => item * 2); // trailing comment
  if (a && b || c) {
    for (const value of doubled) {
      if (value > 10) return value;
    }
  }
  return a ? 1 : 0;
}

export const readConstant = (name: string): string => \`\${name} #1f2328 // not a comment\`;
`;

const TEST_CODE = `import { describe, expect, it } from "vitest";

describe("example suite", () => {
  it("runs one assertion", () => {
    expect(1 + 1).toBe(2);
  });
});
`;

const folder = mkdtempSync(join(tmpdir(), "metric-typescript-"));
mkdirSync(join(folder, "src"), { recursive: true });
writeFileSync(
  join(folder, "tsconfig.json"),
  JSON.stringify({ references: [{ path: "./tsconfig.app.json" }] }),
);
writeFileSync(
  join(folder, "tsconfig.app.json"),
  JSON.stringify({
    compilerOptions: {
      strict: true,
      noEmit: true,
      module: "esnext",
      moduleResolution: "bundler",
      allowImportingTsExtensions: true,
    },
    include: ["src"],
  }),
);
writeFileSync(join(folder, "src/example.ts"), APP_CODE);
writeFileSync(join(folder, "src/example.test.ts"), TEST_CODE);

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe("TypeScript function metrics", () => {
  const result = measureTypeScript(folder);

  it("counts code lines excluding comments, skips concise callbacks and measures complexity", () => {
    const evaluate = result.measurements.find((item) => item.name === "evaluate");
    expect(evaluate).toMatchObject({
      file: "src/example.ts",
      segment: "app",
      // 9 non-comment lines (excludes the block comment inside evaluate).
      lines: 9,
      // 1 base + 1 outer if + 2 logical ops (&&, ||) + 1 for-of + 1 inner if + 1 ternary = 7
      cyclomatic: 7,
      // 1 outer if + 2 logical transitions (&&, ||) + (1+1) for-of + (1+2) inner if + 1 ternary = 9
      cognitive: 9,
    });

    const readConstant = result.measurements.find((item) => item.name === "readConstant");
    expect(readConstant).toMatchObject({
      segment: "app",
      lines: 1,
      cyclomatic: 1,
      cognitive: 0,
    });

    // Concise `.map((item) => item * 2)` is not counted as its own function.
    expect(result.measurements.filter((item) => item.segment === "app")).toHaveLength(2);
    // 9 lines in evaluate + 1 line in readConstant (comments and blanks excluded).
    expect(result.lineCounts.get("app")).toBe(10);
    // 1 leading comment + 2 non-blank lines in block comment + 1 trailing comment (ignores string).
    expect(result.commentLineCounts.get("app")).toBe(4);
  });

  it("measures test callbacks without counting describe wrappers as giant functions", () => {
    const testMeasurements = result.measurements.filter(
      (item) => item.segment === "typescript-tests",
    );
    expect(testMeasurements).toHaveLength(1);
    expect(testMeasurements[0]?.lines).toBe(3);
    expect(result.lineCounts.get("typescript-tests")).toBe(6);
    expect(result.commentLineCounts.get("typescript-tests")).toBe(0);
  });
});
