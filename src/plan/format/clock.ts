// Clock times as the user reads them, in the user's language and conventions, or the clock they
// chose (see docs/spec/dates-and-language.md).
import { convertToPlainTime, reuseDateTimeFormat, type Format } from "./index.ts";

// The language's own short time, unless a clock is chosen. `timeStyle` keeps the language's hour
// digits even with another clock ("06:00 pm" in en-GB), so a chosen clock spells them out: no
// leading zero on a 12-hour clock, always two digits on a 24-hour one.
const reuseClockFormat = ({ locale, hourCycle }: Format) =>
  reuseDateTimeFormat(
    locale,
    hourCycle
      ? { hour: hourCycle === "h12" ? "numeric" : "2-digit", minute: "2-digit", hourCycle }
      : { timeStyle: "short" },
  );

/** A minute of the day as a clock time: "07:30" or "7:30 AM". Minutes past midnight wrap. */
export function format(minutes: number, options: Format = {}): string {
  return reuseClockFormat(options).format(convertToPlainTime(minutes));
}

/** Two clock times as a range: "10:00–11:30" or "10:00 – 11:30 AM". */
export function formatRange(start: number, end: number, options: Format = {}): string {
  return reuseClockFormat(options).formatRange(convertToPlainTime(start), convertToPlainTime(end));
}

/** Where a piece of a formatted range comes from: its start, its end, or between them. */
export type RangePiece = { text: string; source: "startRange" | "endRange" | "shared" };

/**
 * Two clock times as a range, in pieces, so the start and the end can each go in a `<time>`
 * element: "10:00", "–", "11:30", or "10:00", " – ", "11:30", " AM".
 */
export function formatRangeToParts(start: number, end: number, options: Format = {}): RangePiece[] {
  const pieces: RangePiece[] = [];
  for (const part of reuseClockFormat(options).formatRangeToParts(
    convertToPlainTime(start),
    convertToPlainTime(end),
  )) {
    const last = pieces.at(-1);
    // Intl splits each piece into hours, separators and minutes; only where they come from matters.
    if (last?.source === part.source) {
      last.text += part.value;
      continue;
    }

    pieces.push({ text: part.value, source: part.source });
  }

  return pieces;
}
