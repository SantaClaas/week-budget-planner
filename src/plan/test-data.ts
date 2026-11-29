import { sanitizeActivityName } from "./activity/name.ts";
import { sanitizeBudgetMinutes, sanitizeDayCount, sanitizeLength } from "./time.ts";
import { type Activity } from "./activity/index.ts";
import { type Block } from "./block/index.ts";
import { type Hue, type Shape } from "./activity/look.ts";
import { type Plan, type IdGenerator } from "./index.ts";
import { sanitizeEnd as sanitizeDayEnd, sanitizeStart as sanitizeDayStart } from "./day-hours.ts";
import { sanitizeIndex as sanitizeDayIndex, sanitizeMinute as sanitizeDayMinute } from "./day.ts";
import { sanitize as sanitizeActivityId, type ActivityId } from "./activity/id.ts";
import { sanitize as sanitizeBlockId, type BlockId } from "./block/id.ts";

// Tests write plain numbers and strings. These turn them into checked values through the same
// sanitizers the app uses, which also keeps the test data valid.
function requireValue<Value>(value: Value | undefined, what: string): Value {
  if (value === undefined) throw new Error(`The test data has an invalid ${what}.`);

  return value;
}
export const createActivityId = (id: string): ActivityId =>
  requireValue(sanitizeActivityId(id), "activity id");
export const createBlockId = (id: string): BlockId => requireValue(sanitizeBlockId(id), "block id");

/** New ids a test can predict: "new-activity-1", "new-block-1", "new-activity-2" and so on. */
export function createPredictableIds(): IdGenerator {
  let count = 0;
  return {
    createActivityId: () => createActivityId(`new-activity-${String((count += 1))}`),
    createBlockId: () => createBlockId(`new-block-${String((count += 1))}`),
  };
}

type ActivityValues = {
  id?: string;
  name?: string;
  hue?: Hue;
  shape?: Shape;
  mode?: Activity["mode"];
  budgetMinutes?: number;
  days?: number;
};
export const createActivity = ({
  id = "a",
  mode = "week",
  budgetMinutes = 720,
  days = 5,
  name = "Work",
  ...rest
}: ActivityValues = {}): Activity => ({
  hue: 78,
  shape: "square",
  ...rest,
  id: createActivityId(id),
  name: sanitizeActivityName(name),
  mode,
  budgetMinutes: sanitizeBudgetMinutes(budgetMinutes, mode),
  days: sanitizeDayCount(days),
});

type BlockValues = {
  id?: string;
  activityId?: string;
  day?: number;
  start?: number;
  length?: number;
};
export const createBlock = (values: BlockValues = {}): Block => ({
  id: createBlockId(values.id ?? "b"),
  activityId: createActivityId(values.activityId ?? "a"),
  day: sanitizeDayIndex(values.day ?? 0),
  start: sanitizeDayMinute(values.start ?? 600),
  length: sanitizeLength(values.length ?? 90),
});

export const createDayHours = (start: number, end: number): Pick<Plan, "dayHours"> => ({
  dayHours: { start: sanitizeDayStart(start), end: sanitizeDayEnd(end) },
});
