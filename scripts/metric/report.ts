// Renders docs/METRICS.md from the recorded commit history: current summaries across combined
// rollups and individual segments, embedded SVG timelines, recent commits, and methodology notes.

import type { Rollup, Segment } from "./segment.ts";
import {
  calculateCoveragePercent,
  roundOneDecimal,
  type BundleMetrics,
  type ByteSize,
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

type BundleBucketKey = keyof BundleMetrics;

const BUNDLE_ROWS: readonly { key: BundleBucketKey; label: string; scope: string }[] = [
  {
    key: "initial",
    label: "Initial load",
    scope: "`index.html`, entry JS/CSS, `modulepreload` chunks, preloaded font",
  },
  {
    key: "app",
    label: "App bundle (excl. WASM)",
    scope: "All shipped JS, CSS, HTML and fonts",
  },
  {
    key: "javascript",
    label: "JavaScript",
    scope: "All `.js` chunks, workers, polyfills and service worker",
  },
  { key: "css", label: "CSS", scope: "Stylesheets (`assets/*.css`)" },
  { key: "fonts", label: "Fonts", scope: "Web fonts (`assets/*.woff2`)" },
  { key: "wasm", label: "WebAssembly", scope: "SQLite/Turso and transport `.wasm` modules" },
  {
    key: "total",
    label: "Total (with WASM)",
    scope: "Everything shipped to the browser (excl. `404.html`, `_headers`)",
  },
];

const formatNumber = (value: number): string =>
  Number.isInteger(value) ? value.toString() : value.toFixed(1);

function formatBytes(bytes: number): string {
  const absolute = Math.abs(bytes);
  const sign = bytes < 0 ? "-" : "";
  if (absolute >= 1_000_000) return `${sign}${(absolute / 1_000_000).toFixed(2)} MB`;

  if (absolute >= 1000) return `${sign}${(absolute / 1000).toFixed(1)} KB`;

  return `${sign}${absolute.toString()} B`;
}

function formatByteDelta(current: number, previous: number | undefined): string {
  if (previous === undefined) return "";

  const difference = current - previous;
  if (difference === 0) return "";

  const sign = difference > 0 ? "+" : "";
  return ` (${sign}${formatBytes(difference)})`;
}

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
  const commentDelta = formatDelta(current.comments, previous?.comments);
  const functionDelta = formatDelta(current.functions, previous?.functions);
  return `| **${label}** | ${scope} | ${current.files.toString()} | ${current.lines.toString()}${lineDelta} | ${current.comments.toString()}${commentDelta} | ${current.functions.toString()}${functionDelta} | ${formatDistribution(current.length, previous?.length)} | ${formatDistribution(current.cognitive, previous?.cognitive)} | ${formatDistribution(current.cyclomatic, previous?.cyclomatic)} | ${formatCoverage(current.coverage?.lines, previousWithCoverage?.coverage?.lines)} | ${formatCoverage(current.coverage?.functions, previousWithCoverage?.coverage?.functions)} |`;
}

function formatBundleRow(
  label: string,
  scope: string,
  current: ByteSize,
  previous: ByteSize | undefined,
): string {
  const rawDelta = formatByteDelta(current.raw, previous?.raw);
  const gzipDelta = formatByteDelta(current.gzip, previous?.gzip);
  return `| **${label}** | ${scope} | ${formatBytes(current.raw)}${rawDelta} | ${formatBytes(current.gzip)}${gzipDelta} |`;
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

/** Finds the latest and previous snapshots that recorded bundle sizes. */
function findLatestBundleSnapshots(snapshots: readonly Snapshot[]): {
  latest?: Snapshot;
  previous?: Snapshot;
} {
  let latest: Snapshot | undefined;
  for (let index = snapshots.length - 1; index >= 0; index -= 1) {
    const candidate = snapshots[index];
    if (candidate?.bundle === undefined) continue;

    if (latest === undefined) {
      latest = candidate;
      continue;
    }

    return { latest, previous: candidate };
  }

  return latest === undefined ? {} : { latest };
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
  const bundleText =
    snapshot.bundle === undefined
      ? "—"
      : `${formatBytes(snapshot.bundle.initial.raw)} / ${formatBytes(snapshot.bundle.initial.gzip)}`;
  const subject =
    snapshot.subject.length > 72 ? `${snapshot.subject.slice(0, 71)}…` : snapshot.subject;
  return `| \`${shortHash}\` | ${date} | ${all.lines.toString()} (${shipped.lines.toString()}) | ${all.comments.toString()} | ${all.functions.toString()} (${shipped.functions.toString()}) | ${formatNumber(shipped.length.median)} / ${formatNumber(shipped.length.p90)} | ${formatNumber(shipped.cognitive.median)} / ${formatNumber(shipped.cognitive.p90)} | ${formatNumber(shipped.cyclomatic.median)} / ${formatNumber(shipped.cyclomatic.p90)} | ${coverageText} | ${bundleText} | ${escapeTableCell(subject)} |`;
}

function renderBundleSection(snapshots: readonly Snapshot[]): string {
  const { latest, previous } = findLatestBundleSnapshots(snapshots);
  if (latest?.bundle === undefined) return "";

  const currentBundle = latest.bundle;
  const rows = BUNDLE_ROWS.map((row) =>
    formatBundleRow(row.label, row.scope, currentBundle[row.key], previous?.bundle?.[row.key]),
  );
  return `

### Bundle size

| Bucket | Scope | Uncompressed | Gzip |
| --- | --- | ---: | ---: |
${rows.join("\n")}`;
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
    const labels = ROLLUP_LABELS[rollup];
    const previousCovered = findPreviousCoveredSnapshot(
      snapshots,
      (snapshot) => snapshot.combined[rollup],
    );
    return formatSummaryRow(
      labels.label,
      labels.scope,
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
    const labels = SEGMENT_LABELS[segment];
    const previousCovered = findPreviousCoveredSnapshot(
      snapshots,
      (snapshot) => snapshot.segments[segment],
    );
    return formatSummaryRow(
      labels.label,
      labels.scope,
      latest.segments[segment],
      previous?.segments[segment],
      previousCovered?.segments[segment],
    );
  });

  const recentCommits = snapshots
    .slice(-15)
    .toReversed()
    .map((snapshot) => formatCommitRow(snapshot));
  const bundleSection = renderBundleSection(snapshots);

  return `<!-- Generated by scripts/build-metrics.ts. Don't edit by hand: run \`pnpm metrics\`. -->

# Codebase metrics

A timeline of lines of code, comment lines, bundle size, function length, complexity and test coverage across commits, updated automatically on pushes to \`main\` by [\`.github/workflows/metrics.yml\`](../.github/workflows/metrics.yml). The underlying data lives in [\`docs/metrics/history.jsonl\`](metrics/history.jsonl).

**These numbers are observations, not targets.** As [\`docs/guidelines/tests.md\`](guidelines/tests.md) notes (Goodhart's law), turning a measure into a threshold encourages gaming the number rather than writing clear code and useful tests. Modules and functions here are split by meaning, not by line count (see [\`docs/guidelines/principles.md\`](guidelines/principles.md)), so this dashboard has no pass/fail gates.

Latest recorded commit: \`${latestHash}\` (${latestDate}) — ${escapeTableCell(latest.subject)} (${snapshots.length.toString()} commits tracked).

## Current snapshot

Distributions show **median / p90 / max** (deltas compare p90 and counts against the previous recorded commit, and coverage and bundle size against the previous commit with that measurement).

### Combined

| Rollup | Scope | Files | Lines | Comments | Functions | Length (lines) | Cognitive | Cyclomatic | Line coverage | Function coverage |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
${combinedRows.join("\n")}

### By segment

| Segment | Scope | Files | Lines | Comments | Functions | Length (lines) | Cognitive | Cyclomatic | Line coverage | Function coverage |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
${segmentRows.join("\n")}${bundleSection}

## Timelines

![Lines of code over commits](metrics/lines-of-code.svg)

![Lines of comments over commits](metrics/comment-lines.svg)

![App bundle size over commits](metrics/bundle-size.svg)

![Line coverage over commits](metrics/coverage.svg)

![Function length over commits](metrics/function-length.svg)

![Cognitive complexity over commits](metrics/cognitive-complexity.svg)

![Cyclomatic complexity over commits](metrics/cyclomatic-complexity.svg)

## Recent commits

| Commit | Date | Lines (shipped) | Comments | Functions (shipped) | Shipped length (med / p90) | Shipped cognitive (med / p90) | Shipped cyclomatic (med / p90) | Shipped line coverage | Initial bundle (raw / gzip) | Subject |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
${recentCommits.join("\n")}

## How each metric is counted

- **Segments:** Shipped code is separated from tooling and tests, while every segment stays tracked. Combined rollups aggregate raw per-function measurements and raw covered/total counts directly rather than averaging segment summaries.
  - **App (shipped):** \`src/**/*.{ts,tsx}\` (excluding tests and \`.d.ts\` declarations) and \`public/service-worker.js\`.
  - **Rust crates (shipped):** \`crates/**/*.rs\` outside \`#[cfg(test)]\` modules and test functions.
  - **Tooling:** \`scripts/\`, \`oxlint-plugins/\`, \`vite-plugins/\` (excluding tests) and root config files.
  - **TypeScript tests:** \`*.test.ts\`, \`*.test.tsx\` and \`e2e/\`.
  - **Rust tests:** \`#[cfg(test)]\` modules, \`#[test]\` functions and \`*_test.rs\` files in \`crates/\`.
- **Lines of code:** Non-blank, non-comment source lines per segment (standard SLOC), measured from TypeScript 7's parsed AST trivia for TS/TSX/JS and rust-analyzer's \`ra_ap_syntax\` (via \`crates/code-metrics\`) for \`.rs\`. Excludes blank/whitespace-only lines, line/block/doc comments, \`.d.ts\` declarations, generated \`drizzle/\` migrations, \`dist/\`, \`node_modules/\` and the archived \`prototype/\`.
- **Lines of comments:** Non-blank lines containing line, block or doc comments (\`//\`, \`/* ... */\`, \`/** ... */\`, \`///\`, \`//!\`) in the same source files, measured from TypeScript 7's AST trivia and \`ra_ap_syntax\`'s lossless token tree (so comment-like text inside strings or template literals is never counted, and blank lines inside block comments are excluded). A line with code plus a trailing comment counts in both Lines and Comments.
- **Bundle size:** Measured from a production \`vite build\` into a temporary folder, recording both uncompressed bytes and gzip level 9 bytes (capped at raw bytes for pre-compressed \`.woff2\` fonts), excluding \`404.html\` (SPA copy of \`index.html\`) and \`_headers\`. **Initial load** sums \`index.html\` plus the scripts, stylesheets, \`modulepreload\` chunks and preloaded fonts it references (tiers 1–2 in [\`docs/LOADING.md\`](LOADING.md)). The bundle chart plots non-WASM app assets in decimal KB so JS and CSS shifts stay visible alongside the WebAssembly totals in the table.
- **Function length:** Non-blank, non-comment code lines per function, measured from TypeScript 7's parsed AST and trivia for TS/TSX/JS and \`ra_ap_syntax\` + \`cargo metadata\` for \`.rs\`. Comments and docstrings never inflate a function's length. Anonymous one-expression callbacks (such as \`.map((x) => x + 1)\`) and \`describe(...)\` suite wrappers are not counted as standalone functions; inline expression callbacks contribute their branches to the enclosing function.
- **Cyclomatic complexity:** Starts at 1 and adds 1 for each decision point (\`if\`, loops, \`case\` / additional \`match\` branches, \`catch\`, \`let ... else\`, ternary \`?:\`, \`&&\`, \`||\`, \`??\`, and Rust's \`?\`).
- **Cognitive complexity:** Starts at 0 and weights control-flow nesting (\`+1 + nesting\` for \`if\`, \`switch\`/\`match\`, loops, \`catch\`, ternary \`?:\`; flat \`+1\` for \`else if\`, \`else\`, labeled \`break\`/\`continue\`, and each change of logical operator in a chain).
- **Code coverage:** TypeScript line and function coverage comes from Vitest's V8 provider across \`src/\`, \`scripts/\`, \`oxlint-plugins/\` and \`vite-plugins/\`. Rust coverage comes from \`rustc -C instrument-coverage\` and \`llvm-cov\` on native \`cargo test\`, with \`#[cfg(test)]\` line ranges excluded so test code never inflates shipped Rust coverage.
`;
}
