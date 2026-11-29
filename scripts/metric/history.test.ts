import { describe, expect, it } from "vitest";

import {
  parseSnapshotLine,
  format as formatHistory,
  merge as mergeHistory,
  parse as parseHistory,
} from "./history.ts";
import { createSnapshot, type Snapshot } from "./statistics.ts";

function buildSnapshot(commit: string, date: string, subject: string): Snapshot {
  return createSnapshot({
    commit,
    date,
    subject,
    fileCounts: {
      app: 1,
      "rust-crates": 0,
      tooling: 0,
      "typescript-tests": 0,
      "rust-tests": 0,
    },
    lineCounts: {
      app: 25,
      "rust-crates": 0,
      tooling: 0,
      "typescript-tests": 0,
      "rust-tests": 0,
    },
    commentLineCounts: {
      app: 5,
      "rust-crates": 0,
      tooling: 0,
      "typescript-tests": 0,
      "rust-tests": 0,
    },
    measurements: [],
    coverageBySegment: {},
    bundle: {
      initial: { raw: 50_000, gzip: 15_000 },
      app: { raw: 120_000, gzip: 40_000 },
      javascript: { raw: 80_000, gzip: 25_000 },
      css: { raw: 25_000, gzip: 8000 },
      fonts: { raw: 10_000, gzip: 10_000 },
      wasm: { raw: 500_000, gzip: 200_000 },
      total: { raw: 620_000, gzip: 240_000 },
    },
  });
}

describe("metrics history JSONL", () => {
  it("round-trips snapshots and deduplicates by commit in chronological order", () => {
    const older = buildSnapshot("1111111", "2026-11-20T10:00:00Z", "First");
    const newer = buildSnapshot("2222222", "2026-11-22T10:00:00Z", "Second");
    const updatedOlder = buildSnapshot("1111111", "2026-11-20T10:00:00Z", "First revised");

    const merged = mergeHistory([newer, older], [updatedOlder]);
    expect(merged.map((item) => `${item.commit}:${item.subject}`)).toEqual([
      "1111111:First revised",
      "2222222:Second",
    ]);

    const serialized = formatHistory(merged);
    expect(parseHistory(serialized)).toEqual(merged);
  });

  it("rejects malformed snapshot lines", () => {
    expect(() => parseSnapshotLine("{}")).toThrow("Expected segments object.");
    expect(() => parseSnapshotLine("42")).toThrow("Snapshot line must be a JSON object.");
  });
});
