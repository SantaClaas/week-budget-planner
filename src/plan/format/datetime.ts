// The values for HTML's `datetime` attribute on `<time>` elements, for machines to read beside the
// text people read (see docs/spec/dates-and-language.md).
import type { Brand } from "../../brand.ts";
import { convertToPlainTime } from "./index.ts";

/**
 * A value for HTML's `datetime` attribute, as `formatTime` and `formatDuration` write it: "10:30"
 * or "PT1H30M". Its own type, so the text people read can't end up where machines read the value.
 */
export type Datetime = Brand<string, "Datetime">;

/** Only the two functions below write a `Datetime`, each from Temporal's own `toString()`. */
// oxlint-disable-next-line typescript/consistent-type-assertions -- the one place a written value becomes a Datetime (see Branded types in docs/guidelines/typescript.md).
const brand = (value: string): Datetime => value as Datetime;

/** A minute of the day as HTML's `datetime` value for a time: "10:30". Minutes past midnight wrap. */
export const formatTime = (minutes: number): Datetime =>
  brand(convertToPlainTime(minutes).toString({ smallestUnit: "minute" }));

/**
 * A length as HTML's `datetime` value for a duration, in hours and minutes: "PT1H30M", and a day
 * stays "PT24H", since HTML durations have no days.
 */
export const formatDuration = (minutes: number): Datetime =>
  brand(
    Temporal.Duration.from({ minutes: Math.round(Math.abs(minutes)) })
      .round({ largestUnit: "hour" })
      .toString(),
  );
