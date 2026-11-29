// The time a stamp holds (see "Stamps and the clock" in docs/spec/merge.md).
import type { Brand } from "../../brand.ts";
import type { Result } from "../../result.ts";

/**
 * The time a stamp holds: whole milliseconds since 1970, from 0 to 13 digits' worth, which ends in
 * the year 2286. Only the functions below make one, so a stamp's time is always in range.
 */
export type Time = Brand<number, "Time">;

/** The latest time a stamp can hold. */
const MAX_TIME = 9_999_999_999_999;

/**
 * Gives a checked time its brand. Only the functions below call it, with a number they've just
 * checked or made, so this is the one type assertion in the module.
 */
function brand(value: number): Time {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- the one place a checked time becomes a brand (see Branded types in docs/guidelines/typescript.md).
  return value as Time;
}

/**
 * The time a stamp holds for a wall clock reading. A clock before 1970 or after 2286 is held at the
 * nearest end: it's for the edge that reads the clock, which may also tell the person their clock
 * looks wrong (see "A clock that is wrong" in docs/spec/merge.md).
 */
export const sanitize = (instant: Temporal.Instant): Time =>
  brand(Math.min(MAX_TIME, Math.max(0, Math.floor(instant.epochMilliseconds))));

/** A time given as a number, checked strictly, for tests, for what's received and for a stamp's text. */
export const parse = (value: number): Result<Time, "out-of-range"> =>
  Number.isInteger(value) && value >= 0 && value <= MAX_TIME ? brand(value) : "out-of-range";

/** The millisecond after `time`, or "out-of-range" when it's the latest a stamp holds. */
export const increment = (time: Time): Result<Time, "out-of-range"> => parse(time + 1);
