// Collects codebase metrics (lines of code, function length, complexity and coverage) across
// TypeScript and Rust, appends them to docs/metrics/history.jsonl, and renders docs/METRICS.md and
// docs/metrics/*.svg.
//
// Usage:
//   node scripts/build-metrics.ts                      Measure HEAD (with coverage) and render
//   node scripts/build-metrics.ts --no-coverage        Measure static metrics on HEAD and render
//   node scripts/build-metrics.ts --render             Re-render docs/METRICS.md and SVGs from history
//   node scripts/build-metrics.ts --backfill all       Backfill all first-parent commits via worktree
//   node scripts/build-metrics.ts --backfill 50        Backfill the last 50 commits via a worktree
//     [--from main]                                    Branch/revision to backfill (default: HEAD)
//     [--coverage-every 50]                            Also run coverage on every Nth commit + last

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { renderAllCharts } from "./metric/chart.ts";
import { collectRustCoverage, collectTypeScriptCoverage } from "./metric/coverage.ts";
import { mergeHistory, readHistoryFile, writeHistoryFile } from "./metric/history.ts";
import { renderReport } from "./metric/report.ts";
import { measureRust, type RustMetrics } from "./metric/rust.ts";
import { SEGMENTS, type Segment } from "./metric/segment.ts";
import { createSnapshot, type CoverageTotals, type Snapshot } from "./metric/statistics.ts";
import { measureTypeScript, type TypeScriptMetrics } from "./metric/typescript.ts";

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
  | { type: "backfill"; count: number | "all"; revision: string; coverageEvery: number };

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

/** Parses CLI flags into the requested metrics action. */
export function parseArguments(argv: readonly string[]): ParsedArguments {
  let isRenderOnly = false;
  let includeCoverage = true;
  let backfillCount: number | "all" | undefined;
  let revision = "HEAD";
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
      backfillCount = parseBackfillCount(argv[index + 1]);
      index += 1;
      continue;
    }

    if (argument === "--coverage-every") {
      coverageEvery = parsePositiveInteger(argv[index + 1], "--coverage-every");
      index += 1;
      continue;
    }

    if (argument !== "--from") throw new Error(`Unknown option: ${argument ?? ""}`);

    const next = argv[index + 1];
    if (next === undefined || next === "") throw new Error("--from expects a revision.");

    revision = next;
    index += 1;
  }

  if (isRenderOnly) return { type: "render" };

  if (backfillCount !== undefined) {
    return { type: "backfill", count: backfillCount, revision, coverageEvery };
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

function listCommits(folder: string, count: number | "all", revision: string): CommitMetadata[] {
  const countArgs = count === "all" ? [] : ["-n", count.toString()];
  const raw = execFileSync(
    "git",
    ["log", "--first-parent", ...countArgs, "--reverse", "--format=%H%x1f%cI%x1f%s", revision],
    { cwd: folder, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  ).trimEnd();
  if (raw === "") return [];

  return raw.split("\n").map((line) => {
    const [commit = "", date = "", subject = ""] = line.split("\u001F");
    return { commit, date, subject };
  });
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

  return coverageBySegment;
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
  const coverageBySegment = includeCoverage
    ? collectCoverage(folder, rust, rustTargetDirectory)
    : {};

  return createSnapshot({
    commit: metadata.commit,
    date: metadata.date,
    subject: metadata.subject,
    fileCounts: buildSegmentCounts(typescript.fileCounts, rust.fileCounts),
    lineCounts: buildSegmentCounts(typescript.lineCounts, rust.lineCounts),
    measurements: [...typescript.measurements, ...rust.measurements],
    coverageBySegment,
  });
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseCoverageRatio(value: unknown): { covered: number; total: number } | undefined {
  if (!isRecord(value)) return undefined;

  const covered = value["covered"];
  const total = value["total"];
  if (typeof covered !== "number" || typeof total !== "number") return undefined;

  if (!Number.isFinite(covered) || !Number.isFinite(total)) return undefined;

  return { covered, total };
}

function parseCoverageTotals(value: unknown): CoverageTotals | undefined {
  if (!isRecord(value)) return undefined;

  const lines = parseCoverageRatio(value["lines"]);
  const functions = parseCoverageRatio(value["functions"]);
  if (lines === undefined || functions === undefined) return undefined;

  return { lines, functions };
}

function parseJsonLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/**
 * Extracts previously recorded per-segment coverage by commit hash, if history.jsonl exists.
 * Parses raw JSONL lines so existing coverage survives schema additions on static fields.
 */
function readExistingCoverage(path: string): Map<string, Partial<Record<Segment, CoverageTotals>>> {
  const byCommit = new Map<string, Partial<Record<Segment, CoverageTotals>>>();
  if (!existsSync(path)) return byCommit;

  for (const line of readFileSync(path, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;

    const parsed = parseJsonLine(trimmed);
    if (!isRecord(parsed)) continue;

    const commit = parsed["commit"];
    const segments = parsed["segments"];
    if (typeof commit !== "string" || !isRecord(segments)) continue;

    const coverage: Partial<Record<Segment, CoverageTotals>> = {};
    for (const segment of SEGMENTS) {
      const summary = segments[segment];
      if (!isRecord(summary)) continue;

      const parsedCoverage = parseCoverageTotals(summary["coverage"]);
      if (parsedCoverage !== undefined) coverage[segment] = parsedCoverage;
    }

    if (Object.keys(coverage).length > 0) byCommit.set(commit, coverage);
  }

  return byCommit;
}

/** Writes docs/metrics/*.svg and docs/METRICS.md from the current history. */
function writeDashboard(snapshots: readonly Snapshot[]): void {
  mkdirSync(metricsDirectory, { recursive: true });
  const charts = renderAllCharts(snapshots);
  writeFileSync(join(metricsDirectory, "lines-of-code.svg"), charts.linesOfCode);
  writeFileSync(join(metricsDirectory, "coverage.svg"), charts.coverage);
  writeFileSync(join(metricsDirectory, "function-length.svg"), charts.functionLength);
  writeFileSync(join(metricsDirectory, "cognitive-complexity.svg"), charts.cognitiveComplexity);
  writeFileSync(join(metricsDirectory, "cyclomatic-complexity.svg"), charts.cyclomaticComplexity);
  writeFileSync(reportPath, renderReport(snapshots));
  console.log(
    `Wrote ${relative(root, reportPath)} and 5 charts in ${relative(root, metricsDirectory)}/`,
  );
}

/** Runs backfill across historical commits in an isolated temporary git worktree. */
function runBackfill(
  count: number | "all",
  revision: string,
  coverageEvery: number,
  preservedCoverage: ReadonlyMap<string, Partial<Record<Segment, CoverageTotals>>>,
): Snapshot[] {
  const commits = listCommits(root, count, revision);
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
  let cachedTypeScript: TypeScriptMetrics | undefined;
  let cachedRust: RustMetrics | undefined;
  let previousCommit: string | undefined;

  for (const [index, metadata] of commits.entries()) {
    const changedFiles =
      previousCommit === undefined
        ? undefined
        : listChangedFiles(root, previousCommit, metadata.commit);
    const shouldMeasureTs =
      cachedTypeScript === undefined ||
      changedFiles === undefined ||
      changedFiles.some((file) => isTypeScriptRelevantPath(file));
    const shouldMeasureRust =
      cachedRust === undefined ||
      changedFiles === undefined ||
      changedFiles.some((file) => isRustRelevantPath(file));

    const isLast = index === commits.length - 1;
    const preserved = preservedCoverage.get(metadata.commit);
    const shouldCover =
      preserved === undefined &&
      coverageEvery > 0 &&
      (index === 0 || isLast || index % coverageEvery === 0);

    if (index > 0 && (shouldMeasureTs || shouldMeasureRust || shouldCover)) {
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
      cachedTypeScript === undefined || shouldMeasureTs
        ? measureTypeScript(worktree)
        : cachedTypeScript;
    cachedTypeScript = typescript;

    const rust = cachedRust === undefined || shouldMeasureRust ? measureRust(worktree) : cachedRust;
    cachedRust = rust;

    let coverageBySegment: Partial<Record<Segment, CoverageTotals>> = preserved ?? {};
    if (shouldCover) {
      rmSync(join(worktree, "node_modules/.vite"), { recursive: true, force: true });
      try {
        coverageBySegment = collectCoverage(worktree, rust, rustTargetDirectory);
      } catch (error: unknown) {
        // Older commits may not match the current lockfile or test setup; keep static metrics.
        const reason = error instanceof Error ? error.message : String(error);
        console.warn(
          `Coverage skipped for ${metadata.commit.slice(0, 7)}: ${reason.split("\n")[0] ?? ""}`,
        );
      }
    }

    snapshots.push(
      createSnapshot({
        commit: metadata.commit,
        date: metadata.date,
        subject: metadata.subject,
        fileCounts: buildSegmentCounts(typescript.fileCounts, rust.fileCounts),
        lineCounts: buildSegmentCounts(typescript.lineCounts, rust.lineCounts),
        measurements: [...typescript.measurements, ...rust.measurements],
        coverageBySegment,
      }),
    );

    previousCommit = metadata.commit;
    if (shouldCover || index === 0 || isLast || (index + 1) % 25 === 0) {
      const hasCoverage = Object.keys(coverageBySegment).length > 0;
      console.log(
        `[${(index + 1).toString()}/${commits.length.toString()}] ${metadata.commit.slice(0, 7)} ${metadata.date.slice(0, 10)}${hasCoverage ? " (with coverage)" : ""}`,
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

  if (action.type === "record") {
    const metadata = readCommitMetadata(root);
    const rustTargetDirectory = join(root, "target/metrics-coverage");
    const snapshot = measureFolder(root, metadata, action.includeCoverage, rustTargetDirectory);
    const merged = mergeHistory(readHistoryFile(historyPath), [snapshot]);
    writeHistoryFile(historyPath, merged);
    writeDashboard(merged);
    return;
  }

  const preserved = readExistingCoverage(historyPath);
  const backfilled = runBackfill(action.count, action.revision, action.coverageEvery, preserved);
  // Replace history cleanly when backfilling `all`, otherwise merge into existing history.
  const merged =
    action.count === "all"
      ? mergeHistory([], backfilled)
      : mergeHistory(readHistoryFile(historyPath), backfilled);
  writeHistoryFile(historyPath, merged);
  writeDashboard(merged);
}

if (import.meta.main) {
  runMain(process.argv.slice(2));
}
