import type { Length } from "../time.ts";
import { type DayIndex, type DayMinute } from "../day.ts";
import { type ActivityId } from "../activity/id.ts";
import { type BlockId } from "./id.ts";

export type Block = {
  id: BlockId;
  activityId: ActivityId;
  day: DayIndex;
  start: DayMinute;
  /** `start + length` may pass midnight (an overnight block). */
  length: Length;
};
