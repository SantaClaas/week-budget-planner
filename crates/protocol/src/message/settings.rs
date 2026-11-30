//! The plan's one row of settings, each value checked as the app checks it (see `parseSettings` in
//! src/merge/row.ts).

use std::num::NonZeroU8;

use serde::{Deserialize, Serialize};

use super::{Refused, Register};

/// The first of the day hours: a whole hour, 0 to 12.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub(crate) struct DayStart(u8);

impl TryFrom<u8> for DayStart {
    type Error = Refused;

    fn try_from(hour: u8) -> Result<Self, Self::Error> {
        if hour > 12 {
            return Err(Refused("the day hours' start, 0 to 12"));
        }

        Ok(Self(hour))
    }
}

impl From<DayStart> for u8 {
    fn from(hour: DayStart) -> Self {
        hour.0
    }
}

/// The end of the day hours: a whole hour, 13 to 24.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub(crate) struct DayEnd(NonZeroU8);

impl TryFrom<u8> for DayEnd {
    type Error = Refused;

    fn try_from(hour: u8) -> Result<Self, Self::Error> {
        NonZeroU8::new(hour)
            .filter(|hour| (13..=24).contains(&hour.get()))
            .map(Self)
            .ok_or(Refused("the day hours' end, 13 to 24"))
    }
}

impl From<DayEnd> for u8 {
    fn from(hour: DayEnd) -> Self {
        hour.0.get()
    }
}

/// The day hours: each end its own register, since the two never conflict.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DayHours {
    pub(crate) start: Register<DayStart>,
    pub(crate) end: Register<DayEnd>,
}

/// Whether `year` has a 29 February.
const fn is_leap(year: u16) -> bool {
    year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400))
}

/// The number the digits write, or `None` when one isn't a digit.
fn read_number(digits: &str) -> Option<u16> {
    if !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }

    digits.parse().ok()
}

/// Whether the text is an instant as `Temporal.Instant`'s `toString()` writes it, in UTC:
/// `2026-11-15T10:00:00Z`, with a fraction of a second where there is one, without its trailing
/// zeros (`10:00:00.5Z`). Years are the 4 digits the app writes; Temporal's six-digit years past
/// 9999 aren't taken.
fn is_instant(text: &str) -> bool {
    let Some(clock) = text.strip_suffix('Z') else {
        return false;
    };
    let (time, fraction) = clock
        .split_once('.')
        .map_or((clock, None), |(time, fraction)| (time, Some(fraction)));
    // A fraction has 1 to 9 digits and doesn't end in 0, which Temporal leaves out.
    let is_fraction = fraction.is_none_or(|digits| {
        (1..=9).contains(&digits.len())
            && digits.bytes().all(|byte| byte.is_ascii_digit())
            && !digits.ends_with('0')
    });
    let bytes = time.as_bytes();
    let is_layout = bytes.len() == 19
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes[10] == b'T'
        && bytes[13] == b':'
        && bytes[16] == b':';
    if !is_fraction || !is_layout {
        return false;
    }

    let part = |start: usize, end: usize| time.get(start..end).and_then(read_number);
    let (Some(year), Some(month), Some(day), Some(hour), Some(minute), Some(second)) = (
        part(0, 4),
        part(5, 7),
        part(8, 10),
        part(11, 13),
        part(14, 16),
        part(17, 19),
    ) else {
        return false;
    };
    let days = match month {
        2 if is_leap(year) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    (1..=12).contains(&month)
        && (1..=days).contains(&day)
        && hour <= 23
        && minute <= 59
        && second <= 59
}

/// When something happened, as the app writes a `Temporal.Instant`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub(crate) struct Instant(Box<str>);

impl TryFrom<String> for Instant {
    type Error = Refused;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        if !is_instant(&text) {
            return Err(Refused("an instant in UTC, as Temporal writes it"));
        }

        Ok(Self(text.into()))
    }
}

impl From<Instant> for String {
    fn from(instant: Instant) -> Self {
        instant.0.into()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Settings {
    pub(crate) day_hours: DayHours,
    pub(crate) example_loaded_at: Register<Option<Instant>>,
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn keeps_the_day_hours_in_their_range() {
        assert!(DayStart::try_from(0).is_ok());
        assert!(DayStart::try_from(12).is_ok());
        assert!(DayStart::try_from(13).is_err());
        assert!(DayEnd::try_from(13).is_ok());
        assert!(DayEnd::try_from(24).is_ok());
        assert!(DayEnd::try_from(12).is_err());
        assert!(DayEnd::try_from(25).is_err());
    }

    #[test]
    fn keeps_an_instant_as_temporal_writes_it() {
        for text in [
            "2026-11-15T10:00:00Z",
            "2026-11-15T10:00:00.5Z",
            "2026-11-15T10:00:00.123456789Z",
            "2024-02-29T23:59:59Z",
            "0000-01-01T00:00:00Z",
        ] {
            assert!(is_instant(text), "{text}");
        }

        for text in [
            "2026-11-15T10:00:00",
            "2026-11-15T10:00:00+02:00",
            "2026-11-15T10:00:00.50Z",
            "2026-11-15T10:00:00.Z",
            "2026-11-15T10:00:00.1234567891Z",
            "2026-11-15T10:00Z",
            "2026-11-15 10:00:00Z",
            "2026-13-15T10:00:00Z",
            "2025-02-29T10:00:00Z",
            "2026-04-31T10:00:00Z",
            "2026-11-15T24:00:00Z",
            "2026-11-15T10:00:60Z",
            "+2026-11-15T10:00:00Z",
            "yesterday",
        ] {
            assert!(!is_instant(text), "{text}");
        }
    }
}
