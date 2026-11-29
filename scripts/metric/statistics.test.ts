import { describe, expect, it } from "vitest";

import {
  calculateCoveragePercent,
  combineCoverage,
  createSnapshot,
  summarizeDistribution,
  type FunctionMeasurement,
} from "./statistics.ts";

describe("metric statistics", () => {
  it("computes median, p90, max and mean from unsorted values", () => {
    expect(summarizeDistribution([])).toEqual({ median: 0, p90: 0, max: 0, mean: 0 });
    expect(summarizeDistribution([10, 2, 4, 8, 6])).toEqual({
      median: 6,
      p90: 9.2,
      max: 10,
      mean: 6,
    });
  });

  it("combines coverage by raw counts rather than averaging percentages", () => {
    const combined = combineCoverage([
      { lines: { covered: 10, total: 10 }, functions: { covered: 2, total: 2 } },
      { lines: { covered: 50, total: 100 }, functions: { covered: 10, total: 20 } },
      undefined,
    ]);
    expect(combined).toEqual({
      lines: { covered: 60, total: 110 },
      functions: { covered: 12, total: 22 },
    });
    expect(calculateCoveragePercent(combined?.lines)).toBe(54.5);
    expect(calculateCoveragePercent({ covered: 0, total: 0 })).toBeUndefined();
  });

  it("rolls up shipped, language and overall metrics from raw measurements", () => {
    const measurements: FunctionMeasurement[] = [
      {
        name: "appOne",
        file: "src/a.ts",
        line: 1,
        segment: "app",
        lines: 10,
        cyclomatic: 2,
        cognitive: 1,
      },
      {
        name: "rustOne",
        file: "crates/server/src/a.rs",
        line: 1,
        segment: "rust-crates",
        lines: 20,
        cyclomatic: 4,
        cognitive: 3,
      },
      {
        name: "toolOne",
        file: "scripts/a.ts",
        line: 1,
        segment: "tooling",
        lines: 30,
        cyclomatic: 6,
        cognitive: 5,
      },
      {
        name: "testOne",
        file: "src/a.test.ts",
        line: 1,
        segment: "typescript-tests",
        lines: 40,
        cyclomatic: 1,
        cognitive: 0,
      },
      {
        name: "rustTestOne",
        file: "crates/server/src/a.rs",
        line: 50,
        segment: "rust-tests",
        lines: 50,
        cyclomatic: 1,
        cognitive: 0,
      },
    ];

    const snapshot = createSnapshot({
      commit: "abcdef1234567890",
      date: "2026-11-29T12:00:00Z",
      subject: "Track metrics",
      fileCounts: {
        app: 1,
        "rust-crates": 1,
        tooling: 1,
        "typescript-tests": 1,
        "rust-tests": 1,
      },
      lineCounts: {
        app: 100,
        "rust-crates": 200,
        tooling: 50,
        "typescript-tests": 80,
        "rust-tests": 70,
      },
      commentLineCounts: {
        app: 12,
        "rust-crates": 18,
        tooling: 9,
        "typescript-tests": 4,
        "rust-tests": 3,
      },
      measurements,
      coverageBySegment: {
        app: { lines: { covered: 8, total: 10 }, functions: { covered: 1, total: 1 } },
        "rust-crates": { lines: { covered: 18, total: 20 }, functions: { covered: 1, total: 1 } },
        tooling: { lines: { covered: 15, total: 30 }, functions: { covered: 1, total: 2 } },
      },
      bundle: {
        initial: { raw: 40_000, gzip: 12_000 },
        app: { raw: 100_000, gzip: 30_000 },
        javascript: { raw: 70_000, gzip: 20_000 },
        css: { raw: 20_000, gzip: 5000 },
        fonts: { raw: 10_000, gzip: 10_000 },
        wasm: { raw: 500_000, gzip: 200_000 },
        total: { raw: 600_000, gzip: 230_000 },
      },
    });

    expect(snapshot.combined.shipped.functions).toBe(2);
    expect(snapshot.combined.shipped.lines).toBe(300);
    expect(snapshot.combined.shipped.comments).toBe(30);
    expect(snapshot.combined.shipped.length.median).toBe(15);
    expect(snapshot.combined.shipped.coverage?.lines).toEqual({ covered: 26, total: 30 });
    expect(snapshot.combined.typescript.functions).toBe(3);
    expect(snapshot.combined.typescript.lines).toBe(230);
    expect(snapshot.combined.typescript.comments).toBe(25);
    expect(snapshot.combined.rust.functions).toBe(2);
    expect(snapshot.combined.rust.lines).toBe(270);
    expect(snapshot.combined.rust.comments).toBe(21);
    expect(snapshot.combined.all.functions).toBe(5);
    expect(snapshot.combined.all.lines).toBe(500);
    expect(snapshot.combined.all.comments).toBe(46);
    expect(snapshot.combined.all.coverage?.lines).toEqual({ covered: 41, total: 60 });
    expect(snapshot.bundle?.initial).toEqual({ raw: 40_000, gzip: 12_000 });
  });
});
