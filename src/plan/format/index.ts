/**
 * Lengths, counts and weekdays as the user reads them, written by `Intl` in the user's language and
 * conventions (see docs/spec/dates-and-language.md). Clock times are in format/clock.ts, and the
 * values for HTML's `datetime` attribute in format/datetime.ts.
 */

/** How things are written. Empty means the browser's language and its conventions. */
export type Format = {
  /** A BCP 47 language tag, such as "en-GB". */
  locale?: string;
  /** "h23" for a 24-hour clock, "h12" for a 12-hour one. */
  hourCycle?: "h12" | "h23";
};

/** Any Monday: weekdays are formatted from it. */
const REFERENCE_MONDAY = "2024-01-01";

// Creating an `Intl` formatter is slow and the grid formats on every drag frame, so each one is
// made once per set of options.
const durationFormats = new Map<string, Intl.DurationFormat>();
const dateTimeFormats = new Map<string, Intl.DateTimeFormat>();

function reuseDurationFormat(locale: string | undefined, options: Intl.DurationFormatOptions) {
  const key = JSON.stringify([locale, options]);
  let format = durationFormats.get(key);
  if (!format) durationFormats.set(key, (format = new Intl.DurationFormat(locale, options)));

  return format;
}

/** The `Intl.DateTimeFormat` for these options, made once (see above). */
export function reuseDateTimeFormat(
  locale: string | undefined,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = JSON.stringify([locale, options]);
  let format = dateTimeFormats.get(key);
  if (!format) dateTimeFormats.set(key, (format = new Intl.DateTimeFormat(locale, options)));

  return format;
}

/** A minute of the day as a time of day. Minutes past midnight wrap. */
export const convertToPlainTime = (minutes: number): Temporal.PlainTime => {
  const inDay = ((minutes % 1440) + 1440) % 1440;
  return Temporal.PlainTime.from({ hour: Math.floor(inDay / 60), minute: inDay % 60 });
};

/**
 * A length, ignoring its sign: "1 hr, 30 min" (short, for text), "1h 30m" (narrow, for blocks and
 * day totals) or "1 hour, 30 minutes" (long, for screen readers, which read narrow text letter by
 * letter). The words depend on the language.
 */
export function formatLength(
  minutes: number,
  style: "short" | "narrow" | "long" = "short",
  format: Format = {},
): string {
  const total = Math.round(Math.abs(minutes));
  // Every unit is hidden when it's zero, which would leave nothing for a length of zero.
  if (total === 0)
    return reuseDurationFormat(format.locale, { style, minutesDisplay: "always" }).format({
      minutes: 0,
    });

  return reuseDurationFormat(format.locale, { style }).format({
    hours: Math.floor(total / 60),
    minutes: total % 60,
  });
}

const numberFormats = new Map<string, Intl.NumberFormat>();

function reuseNumberFormat(locale: string | undefined, options: Intl.NumberFormatOptions) {
  const key = JSON.stringify([locale, options]);
  let format = numberFormats.get(key);
  if (!format) numberFormats.set(key, (format = new Intl.NumberFormat(locale, options)));

  return format;
}

/** A number of days, as the budget line counts them: "3 days", or "3 Tage" in German. */
export const formatDayCount = (days: number, format: Format = {}): string =>
  reuseNumberFormat(format.locale, { style: "unit", unit: "day", unitDisplay: "long" }).format(
    days,
  );

// The copy is English for now (see Translations in docs/spec/dates-and-language.md), so its words
// take English plurals, whatever the language the numbers are formatted in.
const englishPlurals = new Intl.PluralRules("en");

/**
 * A count with its English word, chosen by the plural rules: "1 block", "3 blocks". The number is
 * formatted in the user's language.
 */
export const formatCount = (
  count: number,
  words: { one: string; other: string },
  format: Format = {},
): string =>
  `${reuseNumberFormat(format.locale, {}).format(count)} ${englishPlurals.select(count) === "one" ? words.one : words.other}`;

/** A day of the week, 0 for Monday: "Mon" or "Monday". */
export function formatWeekday(
  day: number,
  width: "short" | "long" = "short",
  format: Format = {},
): string {
  const date = Temporal.PlainDate.from(REFERENCE_MONDAY).add({ days: day });
  return reuseDateTimeFormat(format.locale, { weekday: width }).format(date);
}
