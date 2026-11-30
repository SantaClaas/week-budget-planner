// Runs the workspace's `week-budget-planner-code-metrics` binary (built on `cargo metadata` and
// `ra_ap_syntax`) and parses its JSON output into `RustMetrics`.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { isRecord } from "./history.ts";
import { SEGMENTS, type Segment } from "./segment.ts";
import type { FunctionMeasurement } from "./statistics.ts";

const REPOSITORY_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** An inclusive 1-based line range belonging to Rust test code. */
export type LineRange = {
  start: number;
  end: number;
};

/** Result of measuring all Rust source files in a repository folder. */
export type RustMetrics = {
  fileCounts: Map<Segment, number>;
  lineCounts: Map<Segment, number>;
  commentLineCounts: Map<Segment, number>;
  measurements: FunctionMeasurement[];
  tests: {
    lineRanges: Map<string, LineRange[]>;
    onlyFiles: Set<string>;
  };
};

const VALID_SEGMENTS: ReadonlySet<string> = new Set(SEGMENTS);

const isSegment = (value: string): value is Segment => VALID_SEGMENTS.has(value);

const createEmptyMetrics = (): RustMetrics => ({
  fileCounts: new Map(),
  lineCounts: new Map(),
  commentLineCounts: new Map(),
  measurements: [],
  tests: {
    lineRanges: new Map(),
    onlyFiles: new Set(),
  },
});

function parseSegmentCounts(value: unknown): Map<Segment, number> {
  const counts = new Map<Segment, number>();
  if (!isRecord(value)) return counts;

  for (const [key, count] of Object.entries(value)) {
    if (isSegment(key) && typeof count === "number") counts.set(key, count);
  }

  return counts;
}

function parseMeasurement(value: unknown): FunctionMeasurement | undefined {
  if (!isRecord(value)) return undefined;

  const { name, file, line, segment, lines, cyclomatic, cognitive } = value;
  if (
    typeof name !== "string" ||
    typeof file !== "string" ||
    typeof line !== "number" ||
    typeof segment !== "string" ||
    !isSegment(segment) ||
    typeof lines !== "number" ||
    typeof cyclomatic !== "number" ||
    typeof cognitive !== "number"
  ) {
    return undefined;
  }

  return { name, file, line, segment, lines, cyclomatic, cognitive };
}

function parseLineRanges(value: unknown): Map<string, LineRange[]> {
  const result = new Map<string, LineRange[]>();
  if (!isRecord(value)) return result;

  for (const [filePath, rawRanges] of Object.entries(value)) {
    if (!Array.isArray(rawRanges)) continue;

    const ranges: LineRange[] = [];
    for (const item of rawRanges) {
      if (isRecord(item) && typeof item["start"] === "number" && typeof item["end"] === "number") {
        ranges.push({ start: item["start"], end: item["end"] });
      }
    }

    if (ranges.length > 0) result.set(filePath, ranges);
  }

  return result;
}

/** Parses the JSON output produced by `week-budget-planner-code-metrics`. */
export function parseRustMetricsReport(json: string): RustMetrics {
  const parsed: unknown = JSON.parse(json);
  if (!isRecord(parsed)) {
    throw new Error("Unexpected JSON output from week-budget-planner-code-metrics.");
  }

  const measurements: FunctionMeasurement[] = [];
  if (Array.isArray(parsed["measurements"])) {
    for (const item of parsed["measurements"]) {
      const measurement = parseMeasurement(item);
      if (measurement !== undefined) measurements.push(measurement);
    }
  }

  const tests = isRecord(parsed["tests"]) ? parsed["tests"] : undefined;
  const onlyFiles = new Set<string>();
  if (tests !== undefined && Array.isArray(tests["onlyFiles"])) {
    for (const item of tests["onlyFiles"]) {
      if (typeof item === "string") onlyFiles.add(item);
    }
  }

  return {
    fileCounts: parseSegmentCounts(parsed["fileCounts"]),
    lineCounts: parseSegmentCounts(parsed["lineCounts"]),
    commentLineCounts: parseSegmentCounts(parsed["commentLineCounts"]),
    measurements,
    tests: {
      lineRanges: parseLineRanges(tests?.["lineRanges"]),
      onlyFiles,
    },
  };
}

let cachedBinary: string | undefined;

function parseArtifactExecutable(line: string): string | undefined {
  if (!line.startsWith("{")) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined;
  }

  if (!isRecord(parsed) || parsed["reason"] !== "compiler-artifact") return undefined;

  const target = parsed["target"];
  const executable = parsed["executable"];
  if (
    isRecord(target) &&
    target["name"] === "week-budget-planner-code-metrics" &&
    typeof executable === "string"
  ) {
    return executable;
  }

  return undefined;
}

/** Builds `week-budget-planner-code-metrics` once and returns its executable path. */
function buildMetricsBinary(): string {
  if (cachedBinary !== undefined && existsSync(cachedBinary)) return cachedBinary;

  const output = execFileSync(
    "cargo",
    ["build", "--locked", "--package", "week-budget-planner-code-metrics", "--message-format=json"],
    { cwd: REPOSITORY_ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );

  for (const line of output.split("\n")) {
    const executable = parseArtifactExecutable(line);
    if (executable !== undefined) {
      cachedBinary = executable;
      return executable;
    }
  }

  throw new Error("Cargo did not emit an executable for week-budget-planner-code-metrics.");
}

/** Measures all Rust source files in `crates/` under `folder` using `ra_ap_syntax`. */
export function measureRust(folder: string): RustMetrics {
  if (!existsSync(join(folder, "crates"))) return createEmptyMetrics();

  const binary = buildMetricsBinary();
  const stdout = execFileSync(binary, [folder], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return parseRustMetricsReport(stdout);
}
