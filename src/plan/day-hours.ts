// The day hours, the hours you're usually awake and planning (see docs/spec/glossary.md).
import type { Result } from "../result.ts";
import { isWholeBetween, sanitizeHour, sanitizeInteger, type Hour } from "./time.ts";

/**
 * The day hours: the week opens scrolled to them, and the first free slot only looks inside them.
 */
export type DayHours = {
  /** Their first hour, 0 to 12. */
  start: Hour;
  /** Their end, 13 to 24. */
  end: Hour;
};

/** The first of the day hours, 0 to 12, for a value that was loaded. */
export const sanitizeStart = (value: number, fallback = 7): Hour =>
  sanitizeHour(sanitizeInteger(value, 0, 12, fallback));

/** The end of the day hours, 13 to 24, for a value that was loaded. */
export const sanitizeEnd = (value: number, fallback = 22): Hour =>
  sanitizeHour(sanitizeInteger(value, 13, 24, fallback));

/** The first of the day hours, checked strictly: a whole hour from 0 to 12. */
export const parseStart = (value: number): Result<Hour, "out-of-range"> =>
  isWholeBetween(value, 0, 12) ? sanitizeHour(value) : "out-of-range";

/** The end of the day hours, checked strictly: a whole hour from 13 to 24. */
export const parseEnd = (value: number): Result<Hour, "out-of-range"> =>
  isWholeBetween(value, 13, 24) ? sanitizeHour(value) : "out-of-range";
