// Collects codebase metrics (function length, complexity and coverage) across TypeScript and Rust,
// appends them to docs/metrics/history.jsonl, and renders docs/METRICS.md and docs/metrics/*.svg.
//
// Usage:
//   node scripts/build-metrics.ts                    Measure HEAD (with coverage) and render
//   node scripts/build-metrics.ts --no-coverage      Measure static metrics on HEAD and render
//   node scripts/build-metrics.ts --render           Re-render docs/METRICS.md and SVGs from history
//   node scripts/build-metrics.ts --backfill 50      Backfill the last 50 commits via a worktree
//     [--coverage-every 10]                          Also run coverage on every Nth commit + HEAD

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { renderAllCharts } from "./metric/chart.ts";
import { collectRustCoverage, collectTypeScriptCoverage } from "./metric/coverage.ts";
import { mergeHistory, readHistoryFile, writeHistoryFile } from "./metric/history.ts";
import { renderReport } from "./metric/report.ts";
import { measureRust } from "./metric/rust.ts";
import { SEGMENTS, type Segment } from "./metric/segment.ts";
import { createSnapshot, type CoverageTotals, type Snapshot } from "./metric/statistics.ts";
import { measureTypeScript } from "./metric/typescript.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const metricsDirectory = join(root, "docs/metrics");
const historyPath = join(metricsDirectory, "history.jsonl");
const reportPath = join(root, "docs/METRICS.md");
const vitestBin = join(root, "node_modules/vitest/vitest.mjs");

type CommitMetadata = {
  commit: string;
  date: string;
  subject: string;
};

type ParsedArguments =
  | { type: "render" }
  | { type: "record"; includeCoverage: boolean }
  | { type: "backfill"; count: number; coverageEvery: number };

function parsePositiveInteger(value: string | undefined, flag: string): number {
  if (value === undefined || !/^[1-9]\d*$/u.test(value)) {
    throw new Error(`${flag} expects a positive integer.`);
  }

  return Math.trunc(Number(value));
}

/** Parses CLI flags into the requested metrics action. */
export function parseArguments(argv: readonly string[]): ParsedArguments {
  let isRenderOnly = false;
  let includeCoverage = true;
  let backfillCount: number | undefined;
  let coverageEvery = 0;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--render") {
      isRenderOnly = true;
      continue;
    }

    if (argument === "--no-coverage") {
      includeCoverage = false;
      continue;
    }

    if (argument === "--backfill") {
      backfillCount = parsePositiveInteger(argv[index + 1], "--backfill");
      index += 1;
      continue;
    }

    if (argument !== "--coverage-every") throw new Error(`Unknown option: ${argument ?? ""}`);

    coverageEvery = parsePositiveInteger(argv[index + 1], "--coverage-every");
    index += 1;
  }

  if (isRenderOnly) return { type: "render" };

  if (backfillCount !== undefined) {
    return { type: "backfill", count: backfillCount, coverageEvery };
  }

  return { type: "record", includeCoverage };
}

function readCommitMetadata(folder: string, revision = "HEAD"): CommitMetadata {
  const raw = execFileSync("git", ["show", "-s", "--format=%H%n%cI%n%s", revision], {
    cwd: folder,
    encoding: "utf8",
  }).trimEnd();
  const [commit = "", date = "", subject = ""] = raw.split("\n");
  return { commit, date, subject };
}

function listRecentCommits(folder: string, count: number): CommitMetadata[] {
  const raw = execFileSync(
    "git",
    ["log", "--first-parent", "-n", count.toString(), "--reverse", "--format=%H%x1f%cI%x1f%s"],
    { cwd: folder, encoding: "utf8" },
  ).trimEnd();
  if (raw === "") return [];

  return raw.split("\n").map((line) => {
    const [commit = "", date = "", subject = ""] = line.split("\u001F");
    return { commit, date, subject };
  });
}

function buildFileCounts(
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

/** Measures one checked-out repository folder and returns its Snapshot. */
function measureFolder(
  folder: string,
  metadata: CommitMetadata,
  includeCoverage: boolean,
  rustTargetDirectory: string,
): Snapshot {
  const typescript = measureTypeScript(folder);
  const rust = measureRust(folder);
  const fileCounts = buildFileCounts(typescript.fileCounts, rust.fileCounts);
  const coverageBySegment: Partial<Record<Segment, CoverageTotals>> = {};

  if (includeCoverage) {
    const typescriptCoverage = collectTypeScriptCoverage(folder, vitestBin);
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
      rust.testLineRanges,
      rust.testOnlyFiles,
      rustTargetDirectory,
    );
    if (rustCoverage !== undefined) coverageBySegment["rust-crates"] = rustCoverage;
  }

  return createSnapshot({
    commit: metadata.commit,
    date: metadata.date,
    subject: metadata.subject,
    fileCounts,
    measurements: [...typescript.measurements, ...rust.measurements],
    coverageBySegment,
  });
}

/** Writes docs/metrics/*.svg and docs/METRICS.md from the current history. */
function writeDashboard(snapshots: readonly Snapshot[]): void {
  mkdirSync(metricsDirectory, { recursive: true });
  const charts = renderAllCharts(snapshots);
  writeFileSync(join(metricsDirectory, "coverage.svg"), charts.coverage);
  writeFileSync(join(metricsDirectory, "function-length.svg"), charts.functionLength);
  writeFileSync(join(metricsDirectory, "cognitive-complexity.svg"), charts.cognitiveComplexity);
  writeFileSync(join(metricsDirectory, "cyclomatic-complexity.svg"), charts.cyclomaticComplexity);
  writeFileSync(reportPath, renderReport(snapshots));
  console.log(
    `Wrote ${relative(root, reportPath)} and 4 charts in ${relative(root, metricsDirectory)}/`,
  );
}

/** Runs backfill across recent commits in an isolated temporary git worktree. */
function runBackfill(count: number, coverageEvery: number): Snapshot[] {
  const commits = listRecentCommits(root, count);
  if (commits.length === 0) return [];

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

  const firstCommit = commits[0];
  if (firstCommit === undefined) return [];

  execFileSync("git", ["worktree", "add", "--detach", worktree, firstCommit.commit], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const snapshots: Snapshot[] = [];
  for (const [index, metadata] of commits.entries()) {
    if (index > 0) {
      execFileSync("git", ["checkout", "--detach", "--force", metadata.commit], {
        cwd: worktree,
        stdio: ["ignore", "pipe", "pipe"],
      });
    }

    const worktreeNodeModules = join(worktree, "node_modules");
    if (!existsSync(worktreeNodeModules)) {
      symlinkSync(join(root, "node_modules"), worktreeNodeModules, "dir");
    }

    const isLast = index === commits.length - 1;
    const shouldCover = coverageEvery > 0 && (index === 0 || isLast || index % coverageEvery === 0);
    if (shouldCover) {
      rmSync(join(worktree, "node_modules/.vite"), { recursive: true, force: true });
    }

    let snapshot: Snapshot;
    try {
      snapshot = measureFolder(worktree, metadata, shouldCover, rustTargetDirectory);
    } catch (error: unknown) {
      if (!shouldCover) throw error;

      // Older commits may not match the current lockfile or test setup; fall back to static metrics.
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`Coverage skipped for ${metadata.commit.slice(0, 7)}: ${reason}`);
      snapshot = measureFolder(worktree, metadata, false, rustTargetDirectory);
    }

    snapshots.push(snapshot);
    console.log(
      `[${(index + 1).toString()}/${commits.length.toString()}] ${metadata.commit.slice(0, 7)} ${metadata.date.slice(0, 10)}${shouldCover ? " (with coverage)" : ""}`,
    );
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
    const backfilled = runBackfill(action.count, action.coverageEvery);
    const merged = mergeHistory(readHistoryFile(historyPath), backfilled);
    writeHistoryFile(historyPath, merged);
    writeDashboard(merged);
    return;
  }

  const metadata = readCommitMetadata(root);
  const rustTargetDirectory = join(root, "target/metrics-coverage");
  const snapshot = measureFolder(root, metadata, action.includeCoverage, rustTargetDirectory);
  const merged = mergeHistory(readHistoryFile(historyPath), [snapshot]);
  writeHistoryFile(historyPath, merged);
  writeDashboard(merged);
}

if (import.meta.main) {
  runMain(process.argv.slice(2));
}
