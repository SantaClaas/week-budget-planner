// Renders docs/METRICS.md from the recorded commit history: current summaries across combined
// rollups and individual segments, embedded SVG timelines, recent commits, and methodology notes.

import type { Rollup, Segment } from "./segment.ts";
import {
  calculateCoveragePercent,
  roundOneDecimal,
  type CoverageRatio,
  type Distribution,
  type Snapshot,
  type Summary,
} from "./statistics.ts";

const ROLLUP_LABELS: Readonly<Record<Rollup, { label: string; scope: string }>> = {
  all: { label: "All code", scope: "All TypeScript + Rust segments" },
  shipped: { label: "Shipped", scope: "App (`src/`, service worker) + Rust crates" },
  typescript: { label: "TypeScript", scope: "App + Tooling + TS tests" },
  rust: { label: "Rust", scope: "Rust crates + Rust tests" },
};

const SEGMENT_LABELS: Readonly<Record<Segment, { label: string; scope: string }>> = {
  app: { label: "App (shipped)", scope: "`src/` (excluding tests), `public/service-worker.js`" },
  "rust-crates": { label: "Rust crates (shipped)", scope: "`crates/` non-test functions" },
  tooling: {
    label: "Tooling",
    scope: "`scripts/`, `oxlint-plugins/`, `vite-plugins/`, configs",
  },
  "typescript-tests": { label: "TypeScript tests", scope: "`*.test.ts(x)`, `e2e/`" },
  "rust-tests": { label: "Rust tests", scope: "`#[cfg(test)]` modules and `*_test.rs`" },
};

const formatNumber = (value: number): string =>
  Number.isInteger(value) ? value.toString() : value.toFixed(1);

function formatDelta(current: number | undefined, previous: number | undefined, unit = ""): string {
  if (current === undefined || previous === undefined) return "";

  const difference = roundOneDecimal(current - previous);
  if (difference === 0) return "";

  const sign = difference > 0 ? "+" : "";
  return ` (${sign}${formatNumber(difference)}${unit})`;
}

function formatDistribution(current: Distribution, previous: Distribution | undefined): string {
  const p90Delta = formatDelta(current.p90, previous?.p90);
  return `${formatNumber(current.median)} / ${formatNumber(current.p90)}${p90Delta} / ${formatNumber(current.max)}`;
}

function formatCoverage(
  current: CoverageRatio | undefined,
  previous: CoverageRatio | undefined,
): string {
  const percent = calculateCoveragePercent(current);
  if (percent === undefined || current === undefined) return "—";

  const previousPercent = calculateCoveragePercent(previous);
  const delta = formatDelta(percent, previousPercent, "%");
  return `${percent.toFixed(1)}%${delta} (${current.covered.toString()}/${current.total.toString()})`;
}

function formatSummaryRow(
  label: string,
  scope: string,
  current: Summary,
  previous: Summary | undefined,
  previousWithCoverage: Summary | undefined,
): string {
  const lineDelta = formatDelta(current.lines, previous?.lines);
  const functionDelta = formatDelta(current.functions, previous?.functions);
  return `| **${label}** | ${scope} | ${current.files.toString()} | ${current.lines.toString()}${lineDelta} | ${current.functions.toString()}${functionDelta} | ${formatDistribution(current.length, previous?.length)} | ${formatDistribution(current.cognitive, previous?.cognitive)} | ${formatDistribution(current.cyclomatic, previous?.cyclomatic)} | ${formatCoverage(current.coverage?.lines, previousWithCoverage?.coverage?.lines)} | ${formatCoverage(current.coverage?.functions, previousWithCoverage?.coverage?.functions)} |`;
}

/** Finds the most recent earlier snapshot that has coverage recorded for `readSummary`. */
function findPreviousCoveredSnapshot(
  snapshots: readonly Snapshot[],
  readSummary: (snapshot: Snapshot) => Summary,
): Snapshot | undefined {
  for (let index = snapshots.length - 2; index >= 0; index -= 1) {
    const candidate = snapshots[index];
    if (candidate !== undefined && readSummary(candidate).coverage !== undefined) return candidate;
  }

  return undefined;
}

const escapeTableCell = (text: string): string =>
  text.replaceAll("|", "\\|").replaceAll("\n", " ").trim();

function formatCommitRow(snapshot: Snapshot): string {
  const shortHash = snapshot.commit.slice(0, 7);
  const date = snapshot.date.slice(0, 10);
  const shipped = snapshot.combined.shipped;
  const all = snapshot.combined.all;
  const linePercent = calculateCoveragePercent(shipped.coverage?.lines);
  const coverageText = linePercent === undefined ? "—" : `${linePercent.toFixed(1)}%`;
  const subject =
    snapshot.subject.length > 72 ? `${snapshot.subject.slice(0, 71)}…` : snapshot.subject;
  return `| \`${shortHash}\` | ${date} | ${all.lines.toString()} (${shipped.lines.toString()}) | ${all.functions.toString()} (${shipped.functions.toString()}) | ${formatNumber(shipped.length.median)} / ${formatNumber(shipped.length.p90)} | ${formatNumber(shipped.cognitive.median)} / ${formatNumber(shipped.cognitive.p90)} | ${formatNumber(shipped.cyclomatic.median)} / ${formatNumber(shipped.cyclomatic.p90)} | ${coverageText} | ${escapeTableCell(subject)} |`;
}

/** Renders the complete Markdown content of `docs/METRICS.md`. */
export function renderReport(snapshots: readonly Snapshot[]): string {
  const latest = snapshots.at(-1);
  if (latest === undefined) {
    return `<!-- Generated by scripts/build-metrics.ts. Don't edit by hand: run \`pnpm metrics\`. -->

# Codebase metrics

No commits have been recorded yet. Run \`pnpm metrics\` to record the current commit.
`;
  }

  const previous = snapshots.length >= 2 ? snapshots.at(-2) : undefined;
  const latestHash = latest.commit.slice(0, 7);
  const latestDate = latest.date.slice(0, 10);

  const combinedOrder: readonly Rollup[] = ["all", "shipped", "typescript", "rust"];
  const combinedRows = combinedOrder.map((rollup) => {
    const meta = ROLLUP_LABELS[rollup];
    const previousCovered = findPreviousCoveredSnapshot(
      snapshots,
      (snapshot) => snapshot.combined[rollup],
    );
    return formatSummaryRow(
      meta.label,
      meta.scope,
      latest.combined[rollup],
      previous?.combined[rollup],
      previousCovered?.combined[rollup],
    );
  });

  const segmentOrder: readonly Segment[] = [
    "app",
    "rust-crates",
    "tooling",
    "typescript-tests",
    "rust-tests",
  ];
  const segmentRows = segmentOrder.map((segment) => {
    const meta = SEGMENT_LABELS[segment];
    const previousCovered = findPreviousCoveredSnapshot(
      snapshots,
      (snapshot) => snapshot.segments[segment],
    );
    return formatSummaryRow(
      meta.label,
      meta.scope,
      latest.segments[segment],
      previous?.segments[segment],
      previousCovered?.segments[segment],
    );
  });

  const recentCommits = snapshots
    .slice(-15)
    .toReversed()
    .map((snapshot) => formatCommitRow(snapshot));

  return `<!-- Generated by scripts/build-metrics.ts. Don't edit by hand: run \`pnpm metrics\`. -->

# Codebase metrics

A timeline of lines of code, function length, complexity and test coverage across commits, updated automatically on pushes to \`main\` by [\`.github/workflows/metrics.yml\`](../.github/workflows/metrics.yml). The underlying data lives in [\`docs/metrics/history.jsonl\`](metrics/history.jsonl).

**These numbers are observations, not targets.** As [\`docs/guidelines/tests.md\`](guidelines/tests.md) notes (Goodhart's law), turning a measure into a threshold encourages gaming the number rather than writing clear code and useful tests. Modules and functions here are split by meaning, not by line count (see [\`docs/guidelines/principles.md\`](guidelines/principles.md)), so this dashboard has no pass/fail gates.

Latest recorded commit: \`${latestHash}\` (${latestDate}) — ${escapeTableCell(latest.subject)} (${snapshots.length.toString()} commits tracked).

## Current snapshot

Distributions show **median / p90 / max** (deltas compare p90 and counts against the previous recorded commit, and coverage against the previous commit with coverage).

### Combined

| Rollup | Scope | Files | Lines | Functions | Length (lines) | Cognitive | Cyclomatic | Line coverage | Function coverage |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
${combinedRows.join("\n")}

### By segment

| Segment | Scope | Files | Lines | Functions | Length (lines) | Cognitive | Cyclomatic | Line coverage | Function coverage |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
${segmentRows.join("\n")}

## Timelines

![Lines of code over commits](metrics/lines-of-code.svg)

![Line coverage over commits](metrics/coverage.svg)

![Function length over commits](metrics/function-length.svg)

![Cognitive complexity over commits](metrics/cognitive-complexity.svg)

![Cyclomatic complexity over commits](metrics/cyclomatic-complexity.svg)

## Recent commits

| Commit | Date | Lines (shipped) | Functions (shipped) | Shipped length (med / p90) | Shipped cognitive (med / p90) | Shipped cyclomatic (med / p90) | Shipped line coverage | Subject |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
${recentCommits.join("\n")}

## How each metric is counted

- **Segments:** Shipped code is separated from tooling and tests, while every segment stays tracked. Combined rollups aggregate raw per-function measurements and raw covered/total counts directly rather than averaging segment summaries.
  - **App (shipped):** \`src/**/*.{ts,tsx}\` (excluding tests and \`.d.ts\` declarations) and \`public/service-worker.js\`.
  - **Rust crates (shipped):** \`crates/**/*.rs\` outside \`#[cfg(test)]\` modules and test functions.
  - **Tooling:** \`scripts/\`, \`oxlint-plugins/\`, \`vite-plugins/\` (excluding tests) and root config files.
  - **TypeScript tests:** \`*.test.ts\`, \`*.test.tsx\` and \`e2e/\`.
  - **Rust tests:** \`#[cfg(test)]\` modules, \`#[test]\` functions and \`*_test.rs\` files in \`crates/\`.
- **Lines of code:** Non-blank, non-comment source lines per segment (standard SLOC), measured from TypeScript 7's parsed AST trivia for TS/TSX/JS and our Rust scanner for \`.rs\`. Excludes blank/whitespace-only lines, line/block/doc comments, \`.d.ts\` declarations, generated \`drizzle/\` migrations, \`dist/\`, \`node_modules/\` and the archived \`prototype/\`.
- **Function length:** Non-blank, non-comment code lines per function, measured from TypeScript 7's parsed AST and trivia for TS/TSX/JS and our Rust scanner for \`.rs\`. Comments and docstrings never inflate a function's length. Anonymous one-expression callbacks (such as \`.map((x) => x + 1)\`) and \`describe(...)\` suite wrappers are not counted as standalone functions; inline expression callbacks contribute their branches to the enclosing function.
- **Cyclomatic complexity:** Starts at 1 and adds 1 for each decision point (\`if\`, loops, \`case\` / additional \`match\` branches, \`catch\`, \`let ... else\`, ternary \`?:\`, \`&&\`, \`||\`, \`??\`, and Rust's \`?\`).
- **Cognitive complexity:** Starts at 0 and weights control-flow nesting (\`+1 + nesting\` for \`if\`, \`switch\`/\`match\`, loops, \`catch\`, ternary \`?:\`; flat \`+1\` for \`else if\`, \`else\`, labeled \`break\`/\`continue\`, and each change of logical operator in a chain).
- **Code coverage:** TypeScript line and function coverage comes from Vitest's V8 provider across \`src/\`, \`scripts/\`, \`oxlint-plugins/\` and \`vite-plugins/\`. Rust coverage comes from \`rustc -C instrument-coverage\` and \`llvm-cov\` on native \`cargo test\`, with \`#[cfg(test)]\` line ranges excluded so test code never inflates shipped Rust coverage.
`;
}
