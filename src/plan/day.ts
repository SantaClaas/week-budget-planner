// A day of the week, and a minute in it: where a block is on the week (see docs/spec/data-model.md).
import type { Brand } from "../brand.ts";
import { DAY, SLOT, clamp, sanitizeInteger, snap, wrapAround } from "./time.ts";

/** The day of the week, 0 for Monday to 6 for Sunday. Temporal's `dayOfWeek` is 1 to 7 instead. */
export type DayIndex = Brand<number, "DayIndex">;
/** Minutes from midnight where a block starts: a multiple of the slot, 0 to 1425. */
export type DayMinute = Brand<number, "DayMinute">;

/**
 * Gives a checked number its brand. The sanitizers below are the only callers, and only with values
 * they've just made valid, so this is the one type assertion in the module.
 */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- Value is the brand to give: a return-only type parameter is what makes this the cast.
function brand<Value extends DayIndex | DayMinute>(value: number): Value {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- the one place a checked number becomes a brand (see Branded types in docs/guidelines/typescript.md).
  return value as Value;
}

// Sanitizers never fail: they turn any number into the nearest valid value, for data that was
// loaded (storage, an import, another tab) or computed.

export const sanitizeIndex = (value: number, fallback = 0): DayIndex =>
  brand<DayIndex>(sanitizeInteger(value, 0, 6, fallback));

/** Wraps any day number around the week, so 7 is Monday again and -1 is Sunday. */
export const wrapIndex = (value: number): DayIndex =>
  brand<DayIndex>(wrapAround(Math.round(value), 7));

export const sanitizeMinute = (value: number, fallback = 540): DayMinute =>
  brand<DayMinute>(clamp(snap(sanitizeInteger(value, 0, DAY, fallback)), 0, DAY - SLOT));
