import { describe, expect, it } from "vitest";

import * as planFile from "./file.ts";
import { createExampleWeek } from "./example.ts";
import { createEmptyPlan } from "./index.ts";
import { createPredictableIds } from "./test-data.ts";

const createExample = () =>
  createExampleWeek(Temporal.Instant.from("2026-10-15T08:00:00Z"), createPredictableIds());

describe("plan file", () => {
  it("round-trips the stored format", () => {
    expect(planFile.parse(planFile.serialize(createExample()), createPredictableIds())).toEqual(
      createExample(),
    );
  });

  it("turns malformed text into an empty plan", () => {
    expect(planFile.parse("{not json", createPredictableIds())).toEqual(createEmptyPlan());
  });

  it("reads only real plan files on import", () => {
    expect(planFile.read(planFile.serialize(createExample()), createPredictableIds())).toEqual(
      createExample(),
    );
    expect(planFile.read("{not json", createPredictableIds())).toBe("not-a-plan");
    expect(planFile.read('{"name": "something else"}', createPredictableIds())).toBe("not-a-plan");
    expect(planFile.read("null", createPredictableIds())).toBe("not-a-plan");
    expect(planFile.read('{"version": 0}', createPredictableIds())).toBe("not-a-plan");
  });

  it("writes the day hours as version 2 does, and reads version 1's", () => {
    const written: unknown = JSON.parse(planFile.serialize(createExample()));
    expect(written).toMatchObject({ version: 2, dayHours: { start: 7, end: 22 } });
    expect(written).not.toHaveProperty("dayStart");

    const versionOne =
      '{"version": 1, "dayStart": 6, "dayEnd": 23, "activities": [], "blocks": []}';
    for (const read of [planFile.read, planFile.parse]) {
      expect(read(versionOne, createPredictableIds())).toMatchObject({
        version: 2,
        dayHours: { start: 6, end: 23 },
      });
    }
  });

  it("recognizes a plan file from a newer version", () => {
    const newer = '{"version": 3, "activities": []}';
    expect(planFile.read(newer, createPredictableIds())).toBe("newer-version");
    expect(planFile.parse(newer, createPredictableIds())).toBe("newer-version");
    expect(planFile.isWrittenByNewerVersion(newer)).toBe(true);
    expect(planFile.isWrittenByNewerVersion(planFile.serialize(createExample()))).toBe(false);
    expect(planFile.isWrittenByNewerVersion("{not json")).toBe(false);
  });
});
