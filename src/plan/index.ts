import * as activityId from "./activity/id.ts";
import type { Activity } from "./activity/index.ts";
import * as blockId from "./block/id.ts";
import type { Block } from "./block/index.ts";
import {
  sanitizeEnd as sanitizeDayEnd,
  sanitizeStart as sanitizeDayStart,
  type DayHours,
} from "./day-hours.ts";

/** The one reusable week: its activities, their blocks and the day hours (see docs/spec/glossary.md). */
export type Plan = {
  /** The stored format's version (see docs/spec/data-model.md). */
  version: 2;
  activities: Activity[];
  blocks: Block[];
  dayHours: DayHours;
  /**
   * When the example week was loaded, as an ISO 8601 time in UTC. Null when there is no example
   * week: it was never loaded, or it was kept or replaced.
   */
  exampleLoadedAt: string | null;
};

export function createEmptyPlan(): Plan {
  return {
    version: 2,
    activities: [],
    blocks: [],
    dayHours: { start: sanitizeDayStart(7), end: sanitizeDayEnd(22) },
    exampleLoadedAt: null,
  };
}

/**
 * Makes new ids for a plan's activities and blocks. Code that needs one takes an `IdGenerator` as an
 * argument, so it stays pure: the app passes {@link randomIds}, and a test passes ids it can predict
 * (see "A pure core, with side effects at the edges" in docs/guidelines/principles.md).
 */
export type IdGenerator = {
  readonly createActivityId: () => activityId.ActivityId;
  readonly createBlockId: () => blockId.BlockId;
};

/** New random 12-character ids. */
export const randomIds: IdGenerator = {
  createActivityId: activityId.create,
  createBlockId: blockId.create,
};
