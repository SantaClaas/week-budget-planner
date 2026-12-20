import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseArguments } from "./build-metrics.ts";
import { parse as parseHistory } from "./metric/history.ts";

describe("metrics script CLI and history", () => {
  it("parses record, render and backfill flags", () => {
    expect(parseArguments([])).toEqual({
      type: "record",
      isCoverageMeasured: true,
      isBundleMeasured: true,
      isCatchingUp: false,
    });
    expect(
      parseArguments(["--no-coverage", "--no-bundle", "--catch-up", "--write-new", "out.jsonl"]),
    ).toEqual({
      type: "record",
      isCoverageMeasured: false,
      isBundleMeasured: false,
      isCatchingUp: true,
      writeNewPath: "out.jsonl",
    });
    expect(parseArguments(["--render"])).toEqual({ type: "render" });
    expect(
      parseArguments(["--backfill", "25", "--coverage-every", "5", "--bundle-every", "10"]),
    ).toEqual({
      type: "backfill",
      count: 25,
      revision: "HEAD",
      coverageEvery: 5,
      bundleEvery: 10,
    });
    expect(parseArguments(["--backfill", "all", "--from", "main"])).toEqual({
      type: "backfill",
      count: "all",
      revision: "main",
      coverageEvery: 0,
      bundleEvery: 0,
    });
  });

  it("rejects unknown flags and non-positive counts", () => {
    expect(() => parseArguments(["--unknown"])).toThrow("Unknown option: --unknown");
    expect(() => parseArguments(["--backfill", "0"])).toThrow(
      "--backfill expects a positive integer.",
    );
    expect(() => parseArguments(["--coverage-every", "abc"])).toThrow(
      "--coverage-every expects a positive integer.",
    );
    expect(() => parseArguments(["--bundle-every", "0"])).toThrow(
      "--bundle-every expects a positive integer.",
    );
    expect(() => parseArguments(["--write-new"])).toThrow("--write-new expects a file path.");
  });

  it("keeps docs/metrics/history.jsonl valid JSONL", () => {
    const historyUrl = new URL("../docs/metrics/history.jsonl", import.meta.url);
    const entries = parseHistory(readFileSync(historyUrl, "utf8"));
    expect(entries.length).toBeGreaterThan(0);
  });
});
