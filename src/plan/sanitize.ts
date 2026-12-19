import { sanitizeActivityName } from "./activity/name.ts";
import { pickDefaultLook } from "./activity/look.ts";
import { sanitizeBudgetMinutes, sanitizeDayCount, sanitizeLength } from "./time.ts";
import { isHue, isShape } from "./activity/look.ts";
import { createEmptyPlan, type Plan, type IdGenerator } from "./index.ts";
import { type Activity } from "./activity/index.ts";
import { type Block } from "./block/index.ts";
import {
  sanitizeEnd as sanitizeDayEnd,
  sanitizeStart as sanitizeDayStart,
  type DayHours,
} from "./day-hours.ts";
import { sanitizeIndex as sanitizeDayIndex, sanitizeMinute as sanitizeDayMinute } from "./day.ts";
import { sanitize as sanitizeActivityId, type ActivityId } from "./activity/id.ts";
import { sanitize as sanitizeBlockId, type BlockId } from "./block/id.ts";

/** A valid instant as a normalized ISO 8601 time in UTC, or null. */
function readTime(value: unknown): string | null {
  if (typeof value !== "string") return null;

  try {
    return Temporal.Instant.from(value).toString();
  } catch {
    return null;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** Anything loaded becomes a number for the sanitizers; what isn't one becomes NaN, their fallback. */
const readNumber = (value: unknown): number =>
  typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
const readString = (value: unknown): string => (typeof value === "string" ? value : "");

/**
 * The activities, and the id each one was stored with mapped to the id it has now, which the
 * blocks find their activity by. An activity with an invalid or repeated id gets a new one.
 */
function sanitizeActivities(
  input: unknown,
  ids: IdGenerator,
): {
  activities: Activity[];
  idsByStoredId: Map<string, ActivityId>;
} {
  const activities: Activity[] = [];
  const idsByStoredId = new Map<string, ActivityId>();
  if (!Array.isArray(input)) return { activities, idsByStoredId };

  for (const raw of input) {
    if (!isRecord(raw)) continue;

    const storedId = readString(raw["id"]);
    const kept = sanitizeActivityId(storedId);
    const isFirst = kept !== undefined && !idsByStoredId.has(storedId);
    const id = isFirst ? kept : ids.createActivityId();
    if (isFirst) idsByStoredId.set(storedId, id);

    const mode = raw["mode"] === "day" ? "day" : "week";
    const look = pickDefaultLook(id, activities);
    const hue = readNumber(raw["hue"]);
    const shape = readString(raw["shape"]);
    activities.push({
      id,
      name: sanitizeActivityName(readString(raw["name"])),
      hue: isHue(hue) ? hue : look.hue,
      shape: isShape(shape) ? shape : look.shape,
      mode,
      budgetMinutes: sanitizeBudgetMinutes(readNumber(raw["budgetMinutes"]), mode),
      days: sanitizeDayCount(readNumber(raw["days"])),
    });
  }

  return { activities, idsByStoredId };
}

/** The blocks whose activity exists. A block with an invalid or repeated id gets a new one. */
function sanitizeBlocks(
  input: unknown,
  activityIdsByStoredId: ReadonlyMap<string, ActivityId>,
  ids: IdGenerator,
): Block[] {
  if (!Array.isArray(input)) return [];

  const blocks: Block[] = [];
  const taken = new Set<BlockId>();
  for (const raw of input) {
    if (!isRecord(raw)) continue;

    const activityId = activityIdsByStoredId.get(readString(raw["activityId"]));
    if (activityId === undefined) continue;

    const storedId = sanitizeBlockId(readString(raw["id"]));
    const id = storedId !== undefined && !taken.has(storedId) ? storedId : ids.createBlockId();
    taken.add(id);
    blocks.push({
      id,
      activityId,
      day: sanitizeDayIndex(readNumber(raw["day"])),
      start: sanitizeDayMinute(readNumber(raw["start"])),
      length: sanitizeLength(readNumber(raw["length"])),
    });
  }

  return blocks;
}

/**
 * The day hours as stored: `dayHours` from version 2 on, and `dayStart` and `dayEnd` before, in
 * version 1 and in data without a version.
 */
function sanitizeDayHours(input: Record<string, unknown>): DayHours {
  const stored =
    typeof input["version"] === "number" && input["version"] >= 2
      ? input["dayHours"]
      : { start: input["dayStart"], end: input["dayEnd"] };
  const hours = isRecord(stored) ? stored : {};
  return {
    start: sanitizeDayStart(readNumber(hours["start"])),
    end: sanitizeDayEnd(readNumber(hours["end"])),
  };
}

/**
 * Turns anything loaded into a valid plan: clamps numbers, snaps times to the slot, gives
 * activities with a missing or unknown color or shape their default (in list order), gives invalid
 * or repeated ids new ones, and drops blocks whose activity doesn't exist.
 *
 * @param input - What was loaded: from storage, an import or another tab.
 * @param ids - Gives the new ids for invalid or repeated ones.
 */
export function sanitizePlan(input: unknown, ids: IdGenerator): Plan {
  if (!isRecord(input)) return createEmptyPlan();

  const { activities, idsByStoredId } = sanitizeActivities(input["activities"], ids);
  return {
    version: 2,
    activities,
    blocks: sanitizeBlocks(input["blocks"], idsByStoredId, ids),
    dayHours: sanitizeDayHours(input),
    exampleLoadedAt: readTime(input["exampleLoadedAt"]),
  };
}
