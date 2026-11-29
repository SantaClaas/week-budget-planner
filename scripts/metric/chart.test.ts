import { describe, expect, it } from "vitest";

import { renderAllCharts, renderLineChart } from "./chart.ts";
import { renderReport } from "./report.ts";
import { createSnapshot, type Snapshot } from "./statistics.ts";

function buildSampleSnapshot(
  commit: string,
  date: string,
  subject: string,
  coveredLines?: number,
  initialRawBytes?: number,
): Snapshot {
  return createSnapshot({
    commit,
    date,
    subject,
    fileCounts: {
      app: 2,
      "rust-crates": 1,
      tooling: 1,
      "typescript-tests": 2,
      "rust-tests": 1,
    },
    lineCounts: {
      app: 120,
      "rust-crates": 80,
      tooling: 40,
      "typescript-tests": 90,
      "rust-tests": 30,
    },
    commentLineCounts: {
      app: 15,
      "rust-crates": 10,
      tooling: 8,
      "typescript-tests": 6,
      "rust-tests": 3,
    },
    measurements: [
      {
        name: "appFn",
        file: "src/a.ts",
        line: 1,
        segment: "app",
        lines: 12,
        cyclomatic: 3,
        cognitive: 2,
      },
      {
        name: "rustFn",
        file: "crates/server/src/a.rs",
        line: 1,
        segment: "rust-crates",
        lines: 18,
        cyclomatic: 4,
        cognitive: 3,
      },
    ],
    coverageBySegment:
      coveredLines === undefined
        ? {}
        : {
            app: {
              lines: { covered: coveredLines, total: 100 },
              functions: { covered: 8, total: 10 },
            },
            "rust-crates": {
              lines: { covered: 40, total: 50 },
              functions: { covered: 4, total: 5 },
            },
          },
    bundle:
      initialRawBytes === undefined
        ? undefined
        : {
            initial: { raw: initialRawBytes, gzip: Math.round(initialRawBytes / 3) },
            app: { raw: initialRawBytes * 2, gzip: Math.round((initialRawBytes * 2) / 3) },
            javascript: { raw: initialRawBytes, gzip: Math.round(initialRawBytes / 3) },
            css: { raw: 25_000, gzip: 6000 },
            fonts: { raw: 36_000, gzip: 36_000 },
            wasm: { raw: 11_600_000, gzip: 3_950_000 },
            total: {
              raw: initialRawBytes * 2 + 11_600_000,
              gzip: Math.round((initialRawBytes * 2) / 3) + 3_950_000,
            },
          },
  });
}

describe("metrics SVG charts and Markdown report", () => {
  it("renders valid accessible SVGs with dark-mode styles and XML escaping", () => {
    const svg = renderLineChart({
      title: "Coverage <test> & more",
      subtitle: "Single point",
      unit: "%",
      fixedMax: 100,
      commits: [{ commit: "abcdef123456", date: "2026-11-29T12:00:00Z" }],
      series: [
        {
          label: "Shipped",
          color: "#0969da",
          darkColor: "#58a6ff",
          values: [82.5],
        },
      ],
    });

    expect(svg).toContain("<svg ");
    expect(svg).toContain("Coverage &lt;test&gt; &amp; more");
    expect(svg).toContain("@media (prefers-color-scheme: dark)");
    expect(svg).toContain("Shipped (82.5%)");
    expect(svg).toContain("<circle ");
  });

  it("renders all seven dashboard charts and the Markdown report with deltas", () => {
    const snapshots = [
      buildSampleSnapshot("1111111aaaa", "2026-11-25T10:00:00Z", "Initial", 70, 300_000),
      buildSampleSnapshot("2222222bbbb", "2026-11-27T10:00:00Z", "Intermediate"),
      buildSampleSnapshot("3333333cccc", "2026-11-29T10:00:00Z", "Latest | with pipe", 80, 330_000),
    ];

    const charts = renderAllCharts(snapshots);
    expect(charts.linesOfCode).toContain("Lines of code over commits");
    expect(charts.commentLines).toContain("Lines of comments over commits");
    expect(charts.bundleSize).toContain("App bundle size over commits");
    expect(charts.bundleSize).toContain("330 KB");
    expect(charts.coverage).toContain("Line coverage over commits");
    expect(charts.functionLength).toContain("Function length over commits");
    expect(charts.cognitiveComplexity).toContain("Cognitive complexity over commits");
    expect(charts.cyclomaticComplexity).toContain("Cyclomatic complexity over commits");

    const markdown = renderReport(snapshots);
    expect(markdown).toContain("These numbers are observations, not targets.");
    expect(markdown).toContain("Latest \\| with pipe");
    expect(markdown).toContain("80.0% (+6.7%)");
    expect(markdown).toContain("330.0 KB (+30.0 KB)");
    expect(markdown).toContain("![Lines of code over commits](metrics/lines-of-code.svg)");
    expect(markdown).toContain("![Lines of comments over commits](metrics/comment-lines.svg)");
    expect(markdown).toContain("![App bundle size over commits](metrics/bundle-size.svg)");
    expect(markdown).toContain("![Line coverage over commits](metrics/coverage.svg)");
  });
});
