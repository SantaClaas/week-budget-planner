import { describe, expect, it } from "vitest";

import { parseRustMetricsReport } from "./rust.ts";

describe("parseRustMetricsReport", () => {
  it("maps the JSON emitted by week-budget-planner-code-metrics into RustMetrics", () => {
    const json = JSON.stringify({
      fileCounts: { "rust-crates": 12, "rust-tests": 9 },
      lineCounts: { "rust-crates": 917, "rust-tests": 601 },
      commentLineCounts: { "rust-crates": 277, "rust-tests": 14 },
      measurements: [
        {
          name: "export_keying_material",
          file: "crates/server/src/relay/web_socket.rs",
          line: 81,
          segment: "rust-crates",
          lines: 12,
          cyclomatic: 2,
          cognitive: 1,
        },
        {
          name: "greets",
          file: "crates/server/src/greet.rs",
          line: 14,
          segment: "rust-tests",
          lines: 4,
          cyclomatic: 1,
          cognitive: 0,
        },
      ],
      tests: {
        lineRanges: {
          "crates/server/src/greet.rs": [{ start: 10, end: 20 }],
        },
        onlyFiles: ["crates/server/tests/integration.rs"],
      },
    });

    const result = parseRustMetricsReport(json);
    expect(result.fileCounts.get("rust-crates")).toBe(12);
    expect(result.fileCounts.get("rust-tests")).toBe(9);
    expect(result.lineCounts.get("rust-crates")).toBe(917);
    expect(result.commentLineCounts.get("rust-crates")).toBe(277);
    expect(result.measurements).toHaveLength(2);
    expect(result.measurements[0]?.name).toBe("export_keying_material");
    expect(result.tests.lineRanges.get("crates/server/src/greet.rs")).toEqual([
      { start: 10, end: 20 },
    ]);
    expect(result.tests.onlyFiles.has("crates/server/tests/integration.rs")).toBe(true);
  });

  it("rejects non-object JSON payloads", () => {
    expect(() => parseRustMetricsReport("[]")).toThrow(
      "Unexpected JSON output from week-budget-planner-code-metrics.",
    );
  });
});
