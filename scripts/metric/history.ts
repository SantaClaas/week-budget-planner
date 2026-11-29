// Reads, merges and writes the append-only commit metrics history in docs/metrics/history.jsonl.
// Each line is one JSON Snapshot, kept in chronological order and deduplicated by commit hash.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { ROLLUPS, SEGMENTS, type Rollup, type Segment } from "./segment.ts";
import type {
  BundleMetrics,
  ByteSize,
  CoverageRatio,
  CoverageTotals,
  Distribution,
  Snapshot,
  Summary,
} from "./statistics.ts";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function readNumber(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`Expected finite number at "${key}".`);
  }

  return value;
}

function readString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string") throw new TypeError(`Expected string at "${key}".`);

  return value;
}

function parseDistribution(value: unknown): Distribution {
  if (!isRecord(value)) throw new Error("Expected distribution object.");

  return {
    median: readNumber(value, "median"),
    p90: readNumber(value, "p90"),
    max: readNumber(value, "max"),
    mean: readNumber(value, "mean"),
  };
}

function parseCoverageRatio(value: unknown): CoverageRatio {
  if (!isRecord(value)) throw new Error("Expected coverage ratio object.");

  return {
    covered: readNumber(value, "covered"),
    total: readNumber(value, "total"),
  };
}

function parseCoverageTotals(value: unknown): CoverageTotals {
  if (!isRecord(value)) throw new Error("Expected coverage totals object.");

  return {
    lines: parseCoverageRatio(value["lines"]),
    functions: parseCoverageRatio(value["functions"]),
  };
}

function parseByteSize(value: unknown): ByteSize {
  if (!isRecord(value)) throw new Error("Expected byte size object.");

  return {
    raw: readNumber(value, "raw"),
    gzip: readNumber(value, "gzip"),
  };
}

function parseBundleMetrics(value: unknown): BundleMetrics {
  if (!isRecord(value)) throw new Error("Expected bundle metrics object.");

  return {
    initial: parseByteSize(value["initial"]),
    app: parseByteSize(value["app"]),
    javascript: parseByteSize(value["javascript"]),
    css: parseByteSize(value["css"]),
    fonts: parseByteSize(value["fonts"]),
    wasm: parseByteSize(value["wasm"]),
    total: parseByteSize(value["total"]),
  };
}

function parseSummary(value: unknown): Summary {
  if (!isRecord(value)) throw new Error("Expected summary object.");

  const summary: Summary = {
    files: readNumber(value, "files"),
    lines: readNumber(value, "lines"),
    comments: readNumber(value, "comments"),
    functions: readNumber(value, "functions"),
    length: parseDistribution(value["length"]),
    cyclomatic: parseDistribution(value["cyclomatic"]),
    cognitive: parseDistribution(value["cognitive"]),
  };
  if (value["coverage"] !== undefined) summary.coverage = parseCoverageTotals(value["coverage"]);

  return summary;
}

function parseSegments(value: unknown): Record<Segment, Summary> {
  if (!isRecord(value)) throw new Error("Expected segments object.");

  return {
    app: parseSummary(value["app"]),
    "rust-crates": parseSummary(value["rust-crates"]),
    tooling: parseSummary(value["tooling"]),
    "typescript-tests": parseSummary(value["typescript-tests"]),
    "rust-tests": parseSummary(value["rust-tests"]),
  };
}

function parseCombined(value: unknown): Record<Rollup, Summary> {
  if (!isRecord(value)) throw new Error("Expected combined object.");

  return {
    all: parseSummary(value["all"]),
    shipped: parseSummary(value["shipped"]),
    typescript: parseSummary(value["typescript"]),
    rust: parseSummary(value["rust"]),
  };
}

/** Parses one JSON line from history.jsonl into a checked Snapshot. */
export function parseSnapshotLine(line: string): Snapshot {
  const parsed: unknown = JSON.parse(line);
  if (!isRecord(parsed)) throw new Error("Snapshot line must be a JSON object.");

  const segments = parseSegments(parsed["segments"]);
  const combined = parseCombined(parsed["combined"]);
  // Verify every segment and rollup key is present.
  for (const segment of SEGMENTS) {
    if (segments[segment] === undefined) throw new Error(`Missing segment "${segment}".`);
  }

  for (const rollup of ROLLUPS) {
    if (combined[rollup] === undefined) throw new Error(`Missing rollup "${rollup}".`);
  }

  const snapshot: Snapshot = {
    commit: readString(parsed, "commit"),
    date: readString(parsed, "date"),
    subject: readString(parsed, "subject"),
    segments,
    combined,
  };
  if (parsed["bundle"] !== undefined) snapshot.bundle = parseBundleMetrics(parsed["bundle"]);

  return snapshot;
}

/** Parses a full history.jsonl string into Snapshots. */
export function parseHistory(text: string): Snapshot[] {
  return text
    .split("\n")
    .values()
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => parseSnapshotLine(line))
    .toArray();
}

/** Formats Snapshots as newline-delimited JSON with a trailing newline. */
export function formatHistory(snapshots: readonly Snapshot[]): string {
  if (snapshots.length === 0) return "";

  return `${snapshots.map((snapshot) => JSON.stringify(snapshot)).join("\n")}\n`;
}

/**
 * Merges incoming snapshots into existing history, replacing any entry with the same commit hash
 * and preserving chronological order by ISO timestamp (then existing order for ties).
 */
export function mergeHistory(
  existing: readonly Snapshot[],
  incoming: readonly Snapshot[],
): Snapshot[] {
  const order = new Map<string, number>();
  const byCommit = new Map<string, Snapshot>();
  let sequence = 0;

  for (const snapshot of [...existing, ...incoming]) {
    if (!order.has(snapshot.commit)) {
      order.set(snapshot.commit, sequence);
      sequence += 1;
    }

    byCommit.set(snapshot.commit, snapshot);
  }

  return byCommit
    .values()
    .toArray()
    .toSorted((first, second) => {
      const dateOrder = first.date.localeCompare(second.date);
      if (dateOrder !== 0) return dateOrder;

      return (order.get(first.commit) ?? 0) - (order.get(second.commit) ?? 0);
    });
}

/** Reads history.jsonl from disk, returning an empty list when the file does not exist yet. */
export function readHistoryFile(path: string): Snapshot[] {
  if (!existsSync(path)) return [];

  return parseHistory(readFileSync(path, "utf8"));
}

/** Writes snapshots to history.jsonl, creating parent directories if needed. */
export function writeHistoryFile(path: string, snapshots: readonly Snapshot[]): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, formatHistory(snapshots));
}
