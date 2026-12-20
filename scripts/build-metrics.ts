// Collects codebase metrics (lines of code, comment lines, bundle size, function length,
// complexity and coverage) across TypeScript and Rust, appends them to docs/metrics/history.jsonl,
// and renders docs/METRICS.md and docs/metrics/*.svg.
//
// Usage:
//   node scripts/build-metrics.ts                      Measure HEAD (with coverage + bundle)
//   node scripts/build-metrics.ts --catch-up           Also backfill any skipped commits since last
//   node scripts/build-metrics.ts --write-new <file>   Write newly recorded snapshots as JSONL
//   node scripts/build-metrics.ts --no-coverage        Skip test coverage collection on HEAD
//   node scripts/build-metrics.ts --no-bundle          Skip production bundle build on HEAD
//   node scripts/build-metrics.ts --render             Re-render docs/METRICS.md and SVGs
//   node scripts/build-metrics.ts --backfill all       Backfill all first-parent commits
//   node scripts/build-metrics.ts --backfill 50        Backfill the last 50 commits via worktree
//     [--from main]                                    Branch/revision to backfill (default: HEAD)
//     [--coverage-every 50]                            Run coverage on every Nth commit + ends
//     [--bundle-every 15]                              Run bundle build on every Nth commit + ends

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { collectBundleMetrics } from "./metric/bundle.ts";
import { renderAllCharts } from "./metric/chart.ts";
import { collectRustCoverage, collectTypeScriptCoverage } from "./metric/coverage.ts";
import {
  readExistingMeasurements,
  type PreservedMeasurements,
  format as formatHistory,
  merge as mergeHistory,
  readFile as readHistoryFile,
  writeFile as writeHistoryFile,
} from "./metric/history.ts";
import { renderReport } from "./metric/report.ts";
import { measureRust, type RustMetrics } from "./metric/rust.ts";
import { SEGMENTS, type Segment } from "./metric/segment.ts";
import {
  createSnapshot,
  type BundleMetrics,
  type CoverageTotals,
  type Snapshot,
} from "./metric/statistics.ts";
import { measureTypeScript, type TypeScriptMetrics } from "./metric/typescript.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const metricsDirectory = join(root, "docs/metrics");
const historyPath = join(metricsDirectory, "history.jsonl");
const reportPath = join(root, "docs/METRICS.md");
const vitestBinary = join(root, "node_modules/vitest/vitest.mjs");
const viteBinary = join(root, "node_modules/vite/bin/vite.js");

type CommitMetadata = {
  commit: string;
  date: string;
  subject: string;
};

type ParsedArguments =
  | { type: "render" }
  | {
      type: "record";
      isCoverageMeasured: boolean;
      isBundleMeasured: boolean;
      isCatchingUp: boolean;
      writeNewPath?: string;
    }
  | {
      type: "backfill";
      count: number | "all";
      revision: string;
      coverageEvery: number;
      bundleEvery: number;
    };

function parsePositiveInteger(value: string | undefined, flag: string): number {
  if (value === undefined || !/^[1-9]\d*$/u.test(value)) {
    throw new Error(`${flag} expects a positive integer.`);
  }

  return Math.trunc(Number(value));
}

function parseBackfillCount(value: string | undefined): number | "all" {
  if (value === "all") return "all";

  return parsePositiveInteger(value, "--backfill");
}

function readRequiredOptionValue(value: string | undefined, flag: string, label: string): string {
  if (value === undefined || value === "") throw new Error(`${flag} expects ${label}.`);

  return value;
}

/** Parses CLI flags into the requested metrics action. */
export function parseArguments(argv: readonly string[]): ParsedArguments {
  let isRenderOnly = false;
  let isCoverageMeasured = true;
  let isBundleMeasured = true;
  let isCatchingUp = false;
  let writeNewPath: string | undefined;
  let backfillCount: number | "all" | undefined;
  let revision = "HEAD";
  let coverageEvery = 0;
  let bundleEvery = 0;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--render") {
      isRenderOnly = true;
      continue;
    }

    if (argument === "--no-coverage") {
      isCoverageMeasured = false;
      continue;
    }

    if (argument === "--no-bundle") {
      isBundleMeasured = false;
      continue;
    }

    if (argument === "--catch-up") {
      isCatchingUp = true;
      continue;
    }

    if (argument === "--write-new") {
      writeNewPath = readRequiredOptionValue(argv[index + 1], "--write-new", "a file path");
      index += 1;
      continue;
    }

    if (argument === "--backfill") {
      backfillCount = parseBackfillCount(argv[index + 1]);
      index += 1;
      continue;
    }

    if (argument === "--coverage-every") {
      coverageEvery = parsePositiveInteger(argv[index + 1], "--coverage-every");
      index += 1;
      continue;
    }

    if (argument === "--bundle-every") {
      bundleEvery = parsePositiveInteger(argv[index + 1], "--bundle-every");
      index += 1;
      continue;
    }

    if (argument !== "--from") throw new Error(`Unknown option: ${argument ?? ""}`);

    revision = readRequiredOptionValue(argv[index + 1], "--from", "a revision");
    index += 1;
  }

  if (isRenderOnly) return { type: "render" };

  if (backfillCount !== undefined) {
    return { type: "backfill", count: backfillCount, revision, coverageEvery, bundleEvery };
  }

  const recordAction: ParsedArguments = {
    type: "record",
    isCoverageMeasured,
    isBundleMeasured,
    isCatchingUp,
  };
  if (writeNewPath !== undefined) recordAction.writeNewPath = writeNewPath;

  return recordAction;
}

function readCommitMetadata(folder: string, revision = "HEAD"): CommitMetadata {
  const raw = execFileSync("git", ["show", "-s", "--format=%H%n%cI%n%s", revision], {
    cwd: folder,
    encoding: "utf8",
  }).trimEnd();
  const [commit = "", date = "", subject = ""] = raw.split("\n");
  return { commit, date, subject };
}

function parseCommitLogOutput(raw: string): CommitMetadata[] {
  if (raw === "") return [];

  return raw.split("\n").map((line) => {
    const [commit = "", date = "", subject = ""] = line.split("\u001F");
    return { commit, date, subject };
  });
}

function listCommits(folder: string, count: number | "all", revision: string): CommitMetadata[] {
  const countArguments = count === "all" ? [] : ["-n", count.toString()];
  const raw = execFileSync(
    "git",
    ["log", "--first-parent", ...countArguments, "--reverse", "--format=%H%x1f%cI%x1f%s", revision],
    { cwd: folder, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  ).trimEnd();
  return parseCommitLogOutput(raw);
}

function isAncestor(folder: string, ancestor: string, descendant: string): boolean {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", ancestor, descendant], {
      cwd: folder,
      stdio: ["ignore", "ignore", "ignore"],
    });
  } catch {
    return false;
  }

  return true;
}

const isMetricsOutputPath = (path: string): boolean =>
  path === "docs/METRICS.md" || path.startsWith("docs/metrics/");

function isMetricsOnlyCommit(folder: string, commit: string): boolean {
  const raw = execFileSync("git", ["diff-tree", "--no-commit-id", "--name-only", "-r", commit], {
    cwd: folder,
    encoding: "utf8",
  }).trimEnd();
  if (raw === "") return false;

  return raw.split("\n").every((path) => isMetricsOutputPath(path));
}

/**
 * Lists unrecorded intermediate first-parent commits between the newest recorded ancestor and
 * `headCommit`, skipping automated metrics-only commits.
 */
function listSkippedCommits(
  folder: string,
  existing: readonly Snapshot[],
  headCommit: string,
): CommitMetadata[] {
  let latestAncestor: string | undefined;
  for (let index = existing.length - 1; index >= 0; index -= 1) {
    const candidate = existing[index]?.commit;
    if (candidate !== undefined && isAncestor(folder, candidate, headCommit)) {
      latestAncestor = candidate;
      break;
    }
  }

  if (latestAncestor === undefined || latestAncestor === headCommit) return [];

  const recorded = new Set(existing.values().map((snapshot) => snapshot.commit));
  const raw = execFileSync(
    "git",
    [
      "log",
      "--first-parent",
      "--reverse",
      "--format=%H%x1f%cI%x1f%s",
      `${latestAncestor}..${headCommit}`,
    ],
    { cwd: folder, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  ).trimEnd();

  return parseCommitLogOutput(raw).filter(
    (metadata) =>
      metadata.commit !== headCommit &&
      !recorded.has(metadata.commit) &&
      !isMetricsOnlyCommit(folder, metadata.commit),
  );
}

function listChangedFiles(folder: string, previousCommit: string, currentCommit: string): string[] {
  const raw = execFileSync("git", ["diff", "--name-only", previousCommit, currentCommit], {
    cwd: folder,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).trimEnd();
  return raw === "" ? [] : raw.split("\n");
}

const isTypeScriptRelevantPath = (path: string): boolean =>
  /\.(?:ts|tsx|js|mjs)$/u.test(path) || /(?:^|\/)tsconfig[^/]*\.json$/u.test(path);

const isRustRelevantPath = (path: string): boolean =>
  path.startsWith("crates/") && path.endsWith(".rs");

function buildSegmentCounts(
  typescriptCounts: ReadonlyMap<Segment, number>,
  rustCounts: ReadonlyMap<Segment, number>,
): Record<Segment, number> {
  const countOf = (segment: Segment): number =>
    (typescriptCounts.get(segment) ?? 0) + (rustCounts.get(segment) ?? 0);
  return {
    app: countOf("app"),
    "rust-crates": countOf("rust-crates"),
    tooling: countOf("tooling"),
    "typescript-tests": countOf("typescript-tests"),
    "rust-tests": countOf("rust-tests"),
  };
}

function collectCoverage(
  folder: string,
  rust: RustMetrics,
  rustTargetDirectory: string,
): Partial<Record<Segment, CoverageTotals>> {
  const coverageBySegment: Partial<Record<Segment, CoverageTotals>> = {};
  const typescriptCoverage = collectTypeScriptCoverage(folder, vitestBinary);
  for (const segment of SEGMENTS) {
    const value = typescriptCoverage[segment];
    if (value !== undefined) coverageBySegment[segment] = value;
  }

  const shippedRustFiles = new Set(
    rust.measurements
      .values()
      .filter((item) => item.segment === "rust-crates")
      .map((item) => item.file),
  );
  const rustCoverage = collectRustCoverage(
    folder,
    [...shippedRustFiles].toSorted(),
    rust.tests.lineRanges,
    rust.tests.onlyFiles,
    rustTargetDirectory,
  );
  if (rustCoverage !== undefined) coverageBySegment["rust-crates"] = rustCoverage;

  return coverageBySegment;
}

const formatFirstErrorLine = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n")[0] ?? "";
};

function collectOptionalCoverage(
  folder: string,
  commit: string,
  rust: RustMetrics,
  rustTargetDirectory: string,
): Partial<Record<Segment, CoverageTotals>> {
  try {
    return collectCoverage(folder, rust, rustTargetDirectory);
  } catch (error: unknown) {
    console.warn(`Coverage skipped for ${commit.slice(0, 7)}: ${formatFirstErrorLine(error)}`);
    return {};
  }
}

function collectOptionalBundle(folder: string, commit: string): BundleMetrics | undefined {
  try {
    return collectBundleMetrics(folder, viteBinary);
  } catch (error: unknown) {
    console.warn(`Bundle skipped for ${commit.slice(0, 7)}: ${formatFirstErrorLine(error)}`);
    return undefined;
  }
}

/** Measures one checked-out repository folder and returns its Snapshot. */
function measureFolder(
  folder: string,
  metadata: CommitMetadata,
  isCoverageIncluded: boolean,
  isBundleIncluded: boolean,
  rustTargetDirectory: string,
): Snapshot {
  const typescript = measureTypeScript(folder);
  const rust = measureRust(folder);
  const coverageBySegment = isCoverageIncluded
    ? collectOptionalCoverage(folder, metadata.commit, rust, rustTargetDirectory)
    : {};
  const bundle = isBundleIncluded ? collectOptionalBundle(folder, metadata.commit) : undefined;

  return createSnapshot({
    commit: metadata.commit,
    date: metadata.date,
    subject: metadata.subject,
    fileCounts: buildSegmentCounts(typescript.fileCounts, rust.fileCounts),
    lineCounts: buildSegmentCounts(typescript.lineCounts, rust.lineCounts),
    commentLineCounts: buildSegmentCounts(typescript.commentLineCounts, rust.commentLineCounts),
    measurements: [...typescript.measurements, ...rust.measurements],
    coverageBySegment,
    bundle,
  });
}

/** Writes docs/metrics/*.svg and docs/METRICS.md from the current history. */
function writeDashboard(snapshots: readonly Snapshot[]): void {
  mkdirSync(metricsDirectory, { recursive: true });
  const charts = renderAllCharts(snapshots);
  writeFileSync(join(metricsDirectory, "lines-of-code.svg"), charts.linesOfCode);
  writeFileSync(join(metricsDirectory, "comment-lines.svg"), charts.commentLines);
  writeFileSync(join(metricsDirectory, "bundle-size.svg"), charts.bundleSize);
  writeFileSync(join(metricsDirectory, "coverage.svg"), charts.coverage);
  writeFileSync(join(metricsDirectory, "function-length.svg"), charts.functionLength);
  writeFileSync(join(metricsDirectory, "cognitive-complexity.svg"), charts.cognitiveComplexity);
  writeFileSync(join(metricsDirectory, "cyclomatic-complexity.svg"), charts.cyclomaticComplexity);
  writeFileSync(reportPath, renderReport(snapshots));
  console.log(
    `Wrote ${relative(root, reportPath)} and 7 charts in ${relative(root, metricsDirectory)}/`,
  );
}

/** Measures a list of historical commits inside an isolated temporary git worktree. */
function measureCommitList(
  commits: readonly CommitMetadata[],
  coverageEvery: number,
  bundleEvery: number,
  preserved: PreservedMeasurements,
): Snapshot[] {
  const firstCommit = commits[0];
  if (firstCommit === undefined) return [];

  using cleanup = new DisposableStack();
  const temporaryBase = mkdtempSync(join(tmpdir(), "metrics-backfill-"));
  const worktree = join(temporaryBase, "tree");
  const rustTargetDirectory = join(root, "target/metrics-coverage");
  cleanup.defer(() => {
    try {
      execFileSync("git", ["worktree", "remove", "--force", worktree], {
        cwd: root,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      // Worktree may not exist if creation failed; rmSync cleans the folder below.
    }

    rmSync(temporaryBase, { recursive: true, force: true });
  });

  execFileSync("git", ["worktree", "add", "--detach", worktree, firstCommit.commit], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const snapshots: Snapshot[] = [];
  let cachedTypeScript: TypeScriptMetrics | undefined;
  let cachedRust: RustMetrics | undefined;
  let previousCommit: string | undefined;

  for (const [index, metadata] of commits.entries()) {
    const changedFiles =
      previousCommit === undefined
        ? undefined
        : listChangedFiles(root, previousCommit, metadata.commit);
    const isTypeScriptMeasured =
      cachedTypeScript === undefined ||
      changedFiles === undefined ||
      changedFiles.some((file) => isTypeScriptRelevantPath(file));
    const isRustMeasured =
      cachedRust === undefined ||
      changedFiles === undefined ||
      changedFiles.some((file) => isRustRelevantPath(file));

    const isLast = index === commits.length - 1;
    const preservedCoverage = preserved.coverage.get(metadata.commit);
    const preservedBundle = preserved.bundle.get(metadata.commit);
    const isCoverageMeasured =
      preservedCoverage === undefined &&
      coverageEvery > 0 &&
      (index === 0 || isLast || index % coverageEvery === 0);
    const isBundleMeasured =
      preservedBundle === undefined &&
      bundleEvery > 0 &&
      (index === 0 || isLast || index % bundleEvery === 0);

    if (
      index > 0 &&
      (isTypeScriptMeasured || isRustMeasured || isCoverageMeasured || isBundleMeasured)
    ) {
      execFileSync("git", ["checkout", "--detach", "--force", metadata.commit], {
        cwd: worktree,
        stdio: ["ignore", "pipe", "pipe"],
      });
    }

    const worktreeNodeModules = join(worktree, "node_modules");
    if (!existsSync(worktreeNodeModules)) {
      symlinkSync(join(root, "node_modules"), worktreeNodeModules, "dir");
    }

    const typescript =
      cachedTypeScript === undefined || isTypeScriptMeasured
        ? measureTypeScript(worktree)
        : cachedTypeScript;
    cachedTypeScript = typescript;

    const rust = cachedRust === undefined || isRustMeasured ? measureRust(worktree) : cachedRust;
    cachedRust = rust;

    let coverageBySegment: Partial<Record<Segment, CoverageTotals>> = preservedCoverage ?? {};
    if (isCoverageMeasured) {
      rmSync(join(worktree, "node_modules/.vite"), { recursive: true, force: true });
      coverageBySegment = collectOptionalCoverage(
        worktree,
        metadata.commit,
        rust,
        rustTargetDirectory,
      );
    }

    let bundle: BundleMetrics | undefined = preservedBundle;
    if (isBundleMeasured) {
      rmSync(join(worktree, "node_modules/.vite"), { recursive: true, force: true });
      bundle = collectOptionalBundle(worktree, metadata.commit);
    }

    snapshots.push(
      createSnapshot({
        commit: metadata.commit,
        date: metadata.date,
        subject: metadata.subject,
        fileCounts: buildSegmentCounts(typescript.fileCounts, rust.fileCounts),
        lineCounts: buildSegmentCounts(typescript.lineCounts, rust.lineCounts),
        commentLineCounts: buildSegmentCounts(typescript.commentLineCounts, rust.commentLineCounts),
        measurements: [...typescript.measurements, ...rust.measurements],
        coverageBySegment,
        bundle,
      }),
    );

    previousCommit = metadata.commit;
    if (isCoverageMeasured || isBundleMeasured || index === 0 || isLast || (index + 1) % 50 === 0) {
      const tags: string[] = [];
      if (Object.keys(coverageBySegment).length > 0) tags.push("coverage");

      if (bundle !== undefined) tags.push("bundle");

      const suffix = tags.length > 0 ? ` (${tags.join(" + ")})` : "";
      console.log(
        `[${(index + 1).toString()}/${commits.length.toString()}] ${metadata.commit.slice(0, 7)} ${metadata.date.slice(0, 10)}${suffix}`,
      );
    }
  }

  return snapshots;
}

function runMain(argv: readonly string[]): void {
  const action = parseArguments(argv);
  if (action.type === "render") {
    const normalized = mergeHistory([], readHistoryFile(historyPath));
    writeHistoryFile(historyPath, normalized);
    writeDashboard(normalized);
    return;
  }

  if (action.type === "backfill") {
    const commits = listCommits(root, action.count, action.revision);
    const preserved = readExistingMeasurements(historyPath);
    const backfilled = measureCommitList(
      commits,
      action.coverageEvery,
      action.bundleEvery,
      preserved,
    );
    // Replace history cleanly when backfilling `all`, otherwise merge into existing history.
    const merged =
      action.count === "all"
        ? mergeHistory([], backfilled)
        : mergeHistory(readHistoryFile(historyPath), backfilled);
    writeHistoryFile(historyPath, merged);
    writeDashboard(merged);
    return;
  }

  const existing = readHistoryFile(historyPath);
  const metadata = readCommitMetadata(root);
  const skippedSnapshots = action.isCatchingUp
    ? measureCommitList(
        listSkippedCommits(root, existing, metadata.commit),
        0,
        0,
        readExistingMeasurements(historyPath),
      )
    : [];
  const rustTargetDirectory = join(root, "target/metrics-coverage");
  const headSnapshot = measureFolder(
    root,
    metadata,
    action.isCoverageMeasured,
    action.isBundleMeasured,
    rustTargetDirectory,
  );
  const incoming = [...skippedSnapshots, headSnapshot];
  if (action.writeNewPath !== undefined) {
    mkdirSync(dirname(action.writeNewPath), { recursive: true });
    writeFileSync(action.writeNewPath, formatHistory(incoming));
  }

  const merged = mergeHistory(existing, incoming);
  writeHistoryFile(historyPath, merged);
  writeDashboard(merged);
}

if (import.meta.main) {
  runMain(process.argv.slice(2));
}
