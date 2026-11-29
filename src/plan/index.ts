import type { Activity } from "./activity/index.ts";
import type { Block } from "./block/index.ts";
import { sanitizeDayEnd, sanitizeDayStart, type Hour } from "./time.ts";

/**
 * The day hours, the hours you're usually awake and planning (see docs/spec/glossary.md): the
 * week opens scrolled to them, and the first free slot only looks inside them.
 */
export type DayHours = {
  /** Their first hour, 0 to 12. */
  start: Hour;
  /** Their end, 13 to 24. */
  end: Hour;
};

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
