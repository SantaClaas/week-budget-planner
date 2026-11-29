// Pure aggregation of per-function measurements and coverage counts into segment summaries and
// combined rollups. Combined rollups always aggregate raw measurements rather than averaging
// summaries.

import { ROLLUP_MEMBERS, SEGMENTS, type Rollup, type Segment } from "./segment.ts";

/** Measurements collected for one function in TypeScript or Rust. */
export type FunctionMeasurement = {
  name: string;
  file: string;
  line: number;
  segment: Segment;
  lines: number;
  cyclomatic: number;
  cognitive: number;
};

/** Covered and total executable units (lines or functions) for exact weighted rollups. */
export type CoverageRatio = {
  covered: number;
  total: number;
};

/** Line and function coverage counts for a segment or combined rollup. */
export type CoverageTotals = {
  lines: CoverageRatio;
  functions: CoverageRatio;
};

/** Distribution of a per-function measurement: median, 90th percentile, maximum and mean. */
export type Distribution = {
  median: number;
  p90: number;
  max: number;
  mean: number;
};

/** Uncompressed and gzip-compressed byte counts for a bundle bucket. */
export type ByteSize = {
  raw: number;
  gzip: number;
};

/** Production bundle sizes broken down by asset category and startup tier. */
export type BundleMetrics = {
  initial: ByteSize;
  app: ByteSize;
  javascript: ByteSize;
  css: ByteSize;
  fonts: ByteSize;
  wasm: ByteSize;
  total: ByteSize;
};

/** Summary statistics for one segment or combined rollup at one commit. */
export type Summary = {
  files: number;
  lines: number;
  comments: number;
  functions: number;
  length: Distribution;
  cyclomatic: Distribution;
  cognitive: Distribution;
  coverage?: CoverageTotals;
};

/** One commit's complete recorded metrics snapshot. */
export type Snapshot = {
  commit: string;
  date: string;
  subject: string;
  segments: Record<Segment, Summary>;
  combined: Record<Rollup, Summary>;
  bundle?: BundleMetrics;
};

const EMPTY_DISTRIBUTION: Distribution = { median: 0, p90: 0, max: 0, mean: 0 };

/** Rounds a number to one decimal place for stable, readable output. */
export const roundOneDecimal = (value: number): number => Math.round(value * 10) / 10;

/** Computes a percentile from a non-empty ascending list using linear interpolation. */
function readPercentile(sorted: readonly number[], fraction: number): number {
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const lowValue = sorted[lower] ?? 0;
  const highValue = sorted[upper] ?? lowValue;
  return roundOneDecimal(lowValue + (highValue - lowValue) * (position - lower));
}

/** Summarizes a list of numeric measurements into median, p90, max and mean. */
export function summarizeDistribution(values: readonly number[]): Distribution {
  if (values.length === 0) return EMPTY_DISTRIBUTION;

  const sorted = values.toSorted((first, second) => first - second);
  const total = sorted.reduce((sum, value) => sum + value, 0);
  return {
    median: readPercentile(sorted, 0.5),
    p90: readPercentile(sorted, 0.9),
    max: sorted.at(-1) ?? 0,
    mean: roundOneDecimal(total / sorted.length),
  };
}

/** Combines multiple coverage totals by summing covered and total counts. */
export function combineCoverage(
  items: readonly (CoverageTotals | undefined)[],
): CoverageTotals | undefined {
  let coveredLines = 0;
  let totalLines = 0;
  let coveredFunctions = 0;
  let totalFunctions = 0;
  let hasAny = false;
  for (const item of items) {
    if (item === undefined) continue;

    hasAny = true;
    coveredLines += item.lines.covered;
    totalLines += item.lines.total;
    coveredFunctions += item.functions.covered;
    totalFunctions += item.functions.total;
  }

  if (!hasAny) return undefined;

  return {
    lines: { covered: coveredLines, total: totalLines },
    functions: { covered: coveredFunctions, total: totalFunctions },
  };
}

/** Computes a coverage percentage rounded to one decimal place, or undefined when total is zero. */
export function calculateCoveragePercent(ratio: CoverageRatio | undefined): number | undefined {
  if (ratio === undefined || ratio.total === 0) return undefined;

  return roundOneDecimal((ratio.covered / ratio.total) * 100);
}

/** Builds a summary from raw function measurements, file/line/comment counts and optional coverage. */
function summarizeMeasurements(
  files: number,
  lines: number,
  comments: number,
  measurements: readonly FunctionMeasurement[],
  coverage?: CoverageTotals,
): Summary {
  const summary: Summary = {
    files,
    lines,
    comments,
    functions: measurements.length,
    length: summarizeDistribution(measurements.map((item) => item.lines)),
    cyclomatic: summarizeDistribution(measurements.map((item) => item.cyclomatic)),
    cognitive: summarizeDistribution(measurements.map((item) => item.cognitive)),
  };
  if (coverage !== undefined) summary.coverage = coverage;

  return summary;
}

/** Raw data gathered for one commit before summarization. */
export type CommitInput = {
  commit: string;
  date: string;
  subject: string;
  fileCounts: Readonly<Record<Segment, number>>;
  lineCounts: Readonly<Record<Segment, number>>;
  commentLineCounts: Readonly<Record<Segment, number>>;
  measurements: readonly FunctionMeasurement[];
  coverageBySegment: Readonly<Partial<Record<Segment, CoverageTotals>>>;
  bundle?: BundleMetrics | undefined;
};

/** Produces a full commit snapshot with every segment and exact combined rollup. */
export function createSnapshot(input: CommitInput): Snapshot {
  const bySegment = new Map<Segment, FunctionMeasurement[]>();
  for (const segment of SEGMENTS) bySegment.set(segment, []);

  for (const measurement of input.measurements) {
    bySegment.get(measurement.segment)?.push(measurement);
  }

  const summarizeSegment = (segment: Segment): Summary =>
    summarizeMeasurements(
      input.fileCounts[segment],
      input.lineCounts[segment],
      input.commentLineCounts[segment],
      bySegment.get(segment) ?? [],
      input.coverageBySegment[segment],
    );

  const summarizeRollup = (rollup: Rollup): Summary => {
    const members = ROLLUP_MEMBERS[rollup];
    const files = members.reduce((sum, segment) => sum + input.fileCounts[segment], 0);
    const lines = members.reduce((sum, segment) => sum + input.lineCounts[segment], 0);
    const comments = members.reduce((sum, segment) => sum + input.commentLineCounts[segment], 0);
    const measurements = members.flatMap((segment) => bySegment.get(segment) ?? []);
    const coverage = combineCoverage(members.map((segment) => input.coverageBySegment[segment]));
    return summarizeMeasurements(files, lines, comments, measurements, coverage);
  };

  const segments: Record<Segment, Summary> = {
    app: summarizeSegment("app"),
    "rust-crates": summarizeSegment("rust-crates"),
    tooling: summarizeSegment("tooling"),
    "typescript-tests": summarizeSegment("typescript-tests"),
    "rust-tests": summarizeSegment("rust-tests"),
  };

  const combined: Record<Rollup, Summary> = {
    all: summarizeRollup("all"),
    shipped: summarizeRollup("shipped"),
    typescript: summarizeRollup("typescript"),
    rust: summarizeRollup("rust"),
  };

  const snapshot: Snapshot = {
    commit: input.commit,
    date: input.date,
    subject: input.subject,
    segments,
    combined,
  };
  if (input.bundle !== undefined) snapshot.bundle = input.bundle;

  return snapshot;
}
