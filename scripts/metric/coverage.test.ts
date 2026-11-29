import { describe, expect, it } from "vitest";

import { parseRustLcov, parseVitestCoverageSummary } from "./coverage.ts";

describe("coverage parsers", () => {
  it("groups Vitest json-summary output into covered TypeScript segments", () => {
    const summary = {
      total: { lines: { covered: 99, total: 99 }, functions: { covered: 99, total: 99 } },
      "/repo/src/plan/week.ts": {
        lines: { covered: 20, total: 25 },
        functions: { covered: 4, total: 5 },
      },
      "/repo/src/plan/week.test.ts": {
        lines: { covered: 10, total: 10 },
        functions: { covered: 2, total: 2 },
      },
      "/repo/scripts/build-metrics.ts": {
        lines: { covered: 30, total: 40 },
        functions: { covered: 5, total: 8 },
      },
    };

    const parsed = parseVitestCoverageSummary(summary, "/repo");
    expect(parsed).toEqual({
      app: { lines: { covered: 20, total: 25 }, functions: { covered: 4, total: 5 } },
      tooling: { lines: { covered: 30, total: 40 }, functions: { covered: 5, total: 8 } },
    });
  });

  it("parses Rust LCOV while excluding test-only files and inline #[cfg(test)] ranges", () => {
    const lcov = [
      "SF:/repo/crates/server/src/base.rs",
      "FN:10,parse",
      "FN:20,unused",
      "FN:40,test_parse",
      "FNDA:5,parse",
      "FNDA:0,unused",
      "FNDA:1,test_parse",
      "DA:10,5",
      "DA:11,5",
      "DA:20,0",
      "DA:40,1",
      "DA:41,1",
      "end_of_record",
      "SF:/repo/crates/server/src/relay/transport_test.rs",
      "FN:1,test_relay",
      "FNDA:1,test_relay",
      "DA:1,1",
      "end_of_record",
      "SF:/opt/cargo/registry/dep/src/lib.rs",
      "FN:1,dep_fn",
      "FNDA:0,dep_fn",
      "DA:1,0",
      "end_of_record",
    ].join("\n");

    const parsed = parseRustLcov(
      lcov,
      "/repo",
      new Map([["crates/server/src/base.rs", [{ start: 38, end: 45 }]]]),
      new Set(["crates/server/src/relay/transport_test.rs"]),
    );

    expect(parsed).toEqual({
      lines: { covered: 2, total: 3 },
      functions: { covered: 1, total: 2 },
    });
  });
});
