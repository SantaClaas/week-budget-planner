import type { Result } from "../result.ts";
import type { IdGenerator } from "./id.ts";
import { sanitizePlan } from "./sanitize.ts";
import { createEmptyPlan, type Plan } from "./index.ts";

/** The newest version of the stored format this app reads and writes. */
const LATEST_VERSION = 2;

/** The stored format, as in examples/example-week.json, with keys in a stable order. */
export function serialize(plan: Plan): string {
  return JSON.stringify(
    {
      version: LATEST_VERSION,
      exampleLoadedAt: plan.exampleLoadedAt,
      dayHours: { start: plan.dayHours.start, end: plan.dayHours.end },
      activities: plan.activities.map(({ id, name, hue, shape, mode, budgetMinutes, days }) => ({
        id,
        name,
        hue,
        shape,
        mode,
        budgetMinutes,
        days,
      })),
      blocks: plan.blocks.map(({ id, activityId, day, start, length }) => ({
        id,
        activityId,
        day,
        start,
        length,
      })),
    },
    null,
    2,
  );
}

/** Whether a newer version of the app wrote the data: a `version` above the latest. */
const isFromNewerVersion = (data: unknown): boolean =>
  typeof data === "object" &&
  data !== null &&
  "version" in data &&
  typeof data.version === "number" &&
  data.version > LATEST_VERSION;

/**
 * Reads an imported plan file strictly, so an import never replaces the plan with an empty one.
 *
 * @param ids - Gives invalid ids new ones.
 * @returns The plan, "not-a-plan" when the text isn't JSON or isn't a plan in the stored format, or
 *   "newer-version" when a newer version of the app wrote it (a `version` above 2). Version 1, with
 *   `dayStart` and `dayEnd` where version 2 has `dayHours`, is read too.
 */
export function read(text: string, ids: IdGenerator): Result<Plan, "not-a-plan" | "newer-version"> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return "not-a-plan";
  }

  if (isFromNewerVersion(data)) return "newer-version";

  const isKnownVersion =
    typeof data === "object" &&
    data !== null &&
    "version" in data &&
    (data.version === 1 || data.version === LATEST_VERSION);
  return isKnownVersion ? sanitizePlan(data, ids) : "not-a-plan";
}

/**
 * Whether the stored text is a plan from a newer version of the app, which this version must
 * neither read as its own nor write over. Text that isn't JSON isn't from a newer version.
 */
export function isWrittenByNewerVersion(text: string): boolean {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return false;
  }

  return isFromNewerVersion(data);
}

/**
 * Parses stored JSON leniently: anything malformed becomes a valid (possibly empty) plan.
 *
 * @param ids - Gives invalid ids new ones.
 * @returns The plan, or "newer-version" for a plan from a newer version, the only one refused, since
 *   sanitizing it would drop whatever this version doesn't know.
 */
export function parse(text: string, ids: IdGenerator): Result<Plan, "newer-version"> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return createEmptyPlan();
  }

  if (isFromNewerVersion(data)) return "newer-version";

  return sanitizePlan(data, ids);
}
