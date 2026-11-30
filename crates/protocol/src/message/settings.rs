//! The plan's one row of settings, each value checked as the app checks it (see `parseSettings` in
//! src/merge/row.ts).

use std::num::NonZeroU8;

use serde::{Deserialize, Serialize};
use thiserror::Error;

use super::Register;

/// The first of the day hours: a whole hour, 0 to 12.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub(crate) struct DayStart(u8);

/// Why a value isn't a `DayStart`: the rule it broke.
#[derive(Debug, Error)]
#[error("not the day hours' start, 0 to 12")]
pub(crate) struct InvalidDayStart;

impl TryFrom<u8> for DayStart {
    type Error = InvalidDayStart;

    fn try_from(hour: u8) -> Result<Self, Self::Error> {
        if hour > 12 {
            return Err(InvalidDayStart);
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

/// Why a value isn't a `DayEnd`: the rule it broke.
#[derive(Debug, Error)]
#[error("not the day hours' end, 13 to 24")]
pub(crate) struct InvalidDayEnd;

impl TryFrom<u8> for DayEnd {
    type Error = InvalidDayEnd;

    fn try_from(hour: u8) -> Result<Self, Self::Error> {
        NonZeroU8::new(hour)
            .filter(|hour| (13..=24).contains(&hour.get()))
            .map(Self)
            .ok_or(InvalidDayEnd)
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

/// Whether the text is an instant as Temporal writes one: in UTC, with a fraction of a second only
/// where there is one, without its trailing zeros (`2026-11-15T10:00:00Z`, `10:00:00.5Z`). jiff,
/// modelled on Temporal, reads the text and writes it back the same way, so text it would write
/// differently, such as an offset other than `Z`, isn't one. Years past 9999, which Temporal writes
/// with six digits, are past jiff's range too, and aren't taken.
fn is_instant(text: &str) -> bool {
    text.parse::<jiff::Timestamp>()
        .is_ok_and(|timestamp| timestamp.to_string() == text)
}

/// When something happened, as the app writes a `Temporal.Instant`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub(crate) struct Instant(Box<str>);

/// Why a value isn't an `Instant`: the rule it broke.
#[derive(Debug, Error)]
#[error("not an instant in UTC, as Temporal writes it")]
pub(crate) struct InvalidInstant;

impl TryFrom<String> for Instant {
    type Error = InvalidInstant;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        if !is_instant(&text) {
            return Err(InvalidInstant);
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
            "2026-11-15t10:00:00z",
            "+010000-01-01T00:00:00Z",
            "yesterday",
        ] {
            assert!(!is_instant(text), "{text}");
        }
    }
}
