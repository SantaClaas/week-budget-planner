// Collects line and function coverage for TypeScript (through Vitest's V8 provider) and Rust
// (through rustc's built-in LLVM coverage instrumentation and llvm-tools).
//
// Both parsers are pure functions of the coverage report text and the repository layout, tested
// independently from running the test suites.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { isRecord } from "./history.ts";
import type { LineRange } from "./rust.ts";
import { COVERED_SEGMENTS, findTypeScriptSegment, type Segment } from "./segment.ts";
import type { CoverageRatio, CoverageTotals } from "./statistics.ts";

function readCoverageRatio(value: unknown): CoverageRatio | undefined {
  if (!isRecord(value)) return undefined;

  const covered = value["covered"];
  const total = value["total"];
  if (typeof covered !== "number" || typeof total !== "number") return undefined;

  return { covered, total };
}

function addRatio(target: CoverageRatio, addition: CoverageRatio): void {
  target.covered += addition.covered;
  target.total += addition.total;
}

/**
 * Parses a Vitest `coverage-summary.json` document into per-segment line and function coverage
 * totals for covered TypeScript segments (`app`, `tooling`).
 *
 * @param raw - Parsed JSON object or JSON string from Vitest's `json-summary` reporter.
 * @param folder - Repository root folder used to turn absolute paths into relative ones.
 */
export function parseVitestCoverageSummary(
  raw: unknown,
  folder: string,
): Partial<Record<Segment, CoverageTotals>> {
  const parsed: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!isRecord(parsed)) return {};

  const totals = new Map<Segment, CoverageTotals>();
  for (const [key, entry] of Object.entries(parsed)) {
    if (key === "total" || !isRecord(entry)) continue;

    const relativePath = relative(folder, key).replaceAll("\\", "/");
    const segment = findTypeScriptSegment(relativePath);
    if (segment === undefined || !COVERED_SEGMENTS.has(segment)) continue;

    const lines = readCoverageRatio(entry["lines"]);
    const functions = readCoverageRatio(entry["functions"]);
    if (lines === undefined || functions === undefined) continue;

    const existing = totals.get(segment) ?? {
      lines: { covered: 0, total: 0 },
      functions: { covered: 0, total: 0 },
    };
    addRatio(existing.lines, lines);
    addRatio(existing.functions, functions);
    totals.set(segment, existing);
  }

  const result: Partial<Record<Segment, CoverageTotals>> = {};
  for (const [segment, counts] of totals) result[segment] = counts;

  return result;
}

const isLineInRanges = (line: number, ranges: readonly LineRange[]): boolean =>
  ranges.some((range) => line >= range.start && line <= range.end);

/**
 * Parses LCOV output from `llvm-cov export --format=lcov`, excluding test-only files and inline
 * `#[cfg(test)]` line ranges so Rust coverage reflects only shipped crate code.
 *
 * @param lcov - Raw LCOV text emitted by `llvm-cov export --format=lcov`.
 * @param folder - Repository root folder used to turn absolute `SF:` paths into relative ones.
 * @param testLineRanges - Inclusive line ranges of `#[cfg(test)]` and `#[test]` items per file.
 * @param testOnlyFiles - Repository-relative Rust paths that contain only tests.
 */
export function parseRustLcov(
  lcov: string,
  folder: string,
  testLineRanges: ReadonlyMap<string, readonly LineRange[]>,
  testOnlyFiles: ReadonlySet<string>,
): CoverageTotals | undefined {
  let coveredLines = 0;
  let totalLines = 0;
  let coveredFunctions = 0;
  let totalFunctions = 0;
  let hasAnyFile = false;

  let currentFile: string | undefined;
  let currentRanges: readonly LineRange[] = [];
  let isCurrentIgnored = true;
  let functionLines = new Map<string, number>();

  for (const rawLine of lcov.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("SF:")) {
      const relativePath = relative(folder, line.slice(3)).replaceAll("\\", "/");
      const isWorkspaceRust =
        relativePath.startsWith("crates/") &&
        relativePath.endsWith(".rs") &&
        !testOnlyFiles.has(relativePath);
      currentFile = isWorkspaceRust ? relativePath : undefined;
      currentRanges = currentFile === undefined ? [] : (testLineRanges.get(currentFile) ?? []);
      isCurrentIgnored = currentFile === undefined;
      functionLines = new Map();
      if (!isCurrentIgnored) hasAnyFile = true;

      continue;
    }

    if (line === "end_of_record") {
      isCurrentIgnored = true;
      currentFile = undefined;
      functionLines = new Map();
      continue;
    }

    if (isCurrentIgnored) continue;

    if (line.startsWith("FN:")) {
      const comma = line.indexOf(",", 3);
      if (comma === -1) continue;

      const lineNumber = Math.trunc(Number(line.slice(3, comma)));
      const name = line.slice(comma + 1);
      if (!Number.isNaN(lineNumber)) functionLines.set(name, lineNumber);

      continue;
    }

    if (line.startsWith("FNDA:")) {
      const comma = line.indexOf(",", 5);
      if (comma === -1) continue;

      const hits = Math.trunc(Number(line.slice(5, comma)));
      const name = line.slice(comma + 1);
      const lineNumber = functionLines.get(name);
      if (lineNumber === undefined || isLineInRanges(lineNumber, currentRanges)) continue;

      totalFunctions += 1;
      if (hits > 0) coveredFunctions += 1;

      continue;
    }

    if (line.startsWith("DA:")) {
      const parts = line.slice(3).split(",");
      const lineNumber = Math.trunc(Number(parts[0] ?? ""));
      const hits = Math.trunc(Number(parts[1] ?? ""));
      if (Number.isNaN(lineNumber) || Number.isNaN(hits)) continue;

      if (isLineInRanges(lineNumber, currentRanges)) continue;

      totalLines += 1;
      if (hits > 0) coveredLines += 1;
    }
  }

  if (!hasAnyFile || (totalLines === 0 && totalFunctions === 0)) return undefined;

  return {
    lines: { covered: coveredLines, total: totalLines },
    functions: { covered: coveredFunctions, total: totalFunctions },
  };
}

/** Runs Vitest with V8 coverage and returns per-segment TypeScript coverage counts. */
export function collectTypeScriptCoverage(
  folder: string,
  vitestBinary: string,
): Partial<Record<Segment, CoverageTotals>> {
  using cleanup = new DisposableStack();
  const reportDirectory = mkdtempSync(join(tmpdir(), "metrics-ts-coverage-"));
  cleanup.defer(() => {
    rmSync(reportDirectory, { recursive: true, force: true });
  });

  execFileSync(
    process.execPath,
    [
      vitestBinary,
      "run",
      "--configLoader",
      "native",
      "--testTimeout=30000",
      "--coverage.enabled",
      "--coverage.provider=v8",
      "--coverage.reporter=json-summary",
      `--coverage.reportsDirectory=${reportDirectory}`,
      "--coverage.include=src/**/*.{ts,tsx}",
      "--coverage.include=scripts/**/*.ts",
      "--coverage.include=oxlint-plugins/**/*.ts",
      "--coverage.include=vite-plugins/**/*.ts",
      "--coverage.exclude=**/*.test.*",
      "--coverage.exclude=**/*.d.ts",
    ],
    {
      cwd: folder,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    },
  );

  const summaryPath = join(reportDirectory, "coverage-summary.json");
  if (!existsSync(summaryPath)) {
    throw new Error(`Vitest did not write ${summaryPath}.`);
  }

  return parseVitestCoverageSummary(readFileSync(summaryPath, "utf8"), folder);
}

/** Finds the directory holding `llvm-profdata` and `llvm-cov` in the active Rust toolchain. */
function findLlvmBinaryDirectory(folder: string): string {
  const sysroot = execFileSync("rustc", ["--print", "sysroot"], {
    cwd: folder,
    encoding: "utf8",
  }).trim();
  const versionOutput = execFileSync("rustc", ["-vV"], { cwd: folder, encoding: "utf8" });
  const hostLine = versionOutput.split("\n").find((line) => line.startsWith("host:"));
  const host = hostLine?.slice("host:".length).trim() ?? "";
  if (host === "") throw new Error("Could not read host triple from `rustc -vV`.");

  const directory = join(sysroot, "lib", "rustlib", host, "bin");
  if (!existsSync(join(directory, "llvm-cov")) || !existsSync(join(directory, "llvm-profdata"))) {
    throw new Error(
      `llvm-tools not installed in ${directory}. Run \`rustup component add llvm-tools\`.`,
    );
  }

  return directory;
}

/** Lists compiled Rust test executables from Cargo's JSON build messages. */
function listRustTestExecutables(
  folder: string,
  targetDirectory: string,
  environment: NodeJS.ProcessEnv,
): string[] {
  const output = execFileSync(
    "cargo",
    ["test", "--locked", "--no-run", "--message-format=json", "--target-dir", targetDirectory],
    { cwd: folder, env: environment, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const executables: string[] = [];
  for (const line of output.split("\n")) {
    if (!line.startsWith("{")) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }

    if (!isRecord(parsed)) continue;

    const profile = parsed["profile"];
    const executable = parsed["executable"];
    if (isRecord(profile) && profile["test"] === true && typeof executable === "string") {
      executables.push(executable);
    }
  }

  return executables;
}

/**
 * Runs `cargo test` with LLVM source-based coverage and returns shipped Rust line and function
 * coverage counts (with `#[cfg(test)]` code excluded).
 *
 * @param targetDirectory - Cargo target directory, reused across commits when backfilling.
 */
export function collectRustCoverage(
  folder: string,
  shippedRustFiles: readonly string[],
  testLineRanges: ReadonlyMap<string, readonly LineRange[]>,
  testOnlyFiles: ReadonlySet<string>,
  targetDirectory: string,
): CoverageTotals | undefined {
  if (shippedRustFiles.length === 0 || !existsSync(join(folder, "Cargo.toml"))) return undefined;

  const llvmBinaryDirectory = findLlvmBinaryDirectory(folder);
  using cleanup = new DisposableStack();
  const profileDirectory = mkdtempSync(join(tmpdir(), "metrics-rust-profile-"));
  cleanup.defer(() => {
    rmSync(profileDirectory, { recursive: true, force: true });
  });

  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    RUSTFLAGS: "-C instrument-coverage",
    LLVM_PROFILE_FILE: join(profileDirectory, "cargo-%p-%m.profraw"),
  };

  execFileSync("cargo", ["test", "--locked", "--target-dir", targetDirectory], {
    cwd: folder,
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });

  const profileFiles = readdirSync(profileDirectory)
    .values()
    .filter((name) => name.endsWith(".profraw"))
    .map((name) => join(profileDirectory, name))
    .toArray();
  if (profileFiles.length === 0) return undefined;

  const mergedProfile = join(profileDirectory, "merged.profdata");
  execFileSync(
    join(llvmBinaryDirectory, "llvm-profdata"),
    ["merge", "-sparse", ...profileFiles, "-o", mergedProfile],
    { cwd: folder, stdio: ["ignore", "pipe", "pipe"] },
  );

  const executables = listRustTestExecutables(folder, targetDirectory, environment);
  const [firstExecutable, ...otherExecutables] = executables;
  if (firstExecutable === undefined) return undefined;

  const objectFlags = otherExecutables.flatMap((binary) => ["--object", binary]);
  const lcov = execFileSync(
    join(llvmBinaryDirectory, "llvm-cov"),
    [
      "export",
      "--format=lcov",
      `--instr-profile=${mergedProfile}`,
      firstExecutable,
      ...objectFlags,
      ...shippedRustFiles,
    ],
    { cwd: folder, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );

  return parseRustLcov(lcov, folder, testLineRanges, testOnlyFiles);
}
