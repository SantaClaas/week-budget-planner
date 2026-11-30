//! A block's row: its id and its registers, each value checked as the app checks it (see
//! `parseBlock` in src/merge/row.ts).

use std::num::NonZeroU16;

use serde::{Deserialize, Serialize};
use thiserror::Error;

use super::Register;
use super::activity::ActivityId;
use super::week::{MINUTES_PER_DAY, MINUTES_PER_SLOT};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub(crate) struct BlockId(Box<str>);

/// Why a value isn't a `BlockId`: the rule it broke.
#[derive(Debug, Error)]
#[error("not a block's id, 1 to 40 characters")]
pub(crate) struct InvalidBlockId;

impl TryFrom<String> for BlockId {
    type Error = InvalidBlockId;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        // An id as the app keeps it: 1 to 40 characters, as JavaScript counts a string's length.
        if !(1..=40).contains(&text.encode_utf16().count()) {
            return Err(InvalidBlockId);
        }

        Ok(Self(text.into()))
    }
}

impl From<BlockId> for String {
    fn from(id: BlockId) -> Self {
        id.0.into()
    }
}

/// The day of the week, 0 for Monday to 6 for Sunday.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub(crate) struct DayIndex(u8);

/// Why a value isn't a `DayIndex`: the rule it broke.
#[derive(Debug, Error)]
#[error("not a day of the week, 0 for Monday to 6 for Sunday")]
pub(crate) struct InvalidDayIndex;

impl TryFrom<u8> for DayIndex {
    type Error = InvalidDayIndex;

    fn try_from(day: u8) -> Result<Self, Self::Error> {
        if day > 6 {
            return Err(InvalidDayIndex);
        }

        Ok(Self(day))
    }
}

impl From<DayIndex> for u8 {
    fn from(day: DayIndex) -> Self {
        day.0
    }
}

/// Where a block starts: minutes from midnight on a slot, 0 to 1425.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u16", into = "u16")]
pub(crate) struct DayMinute(u16);

/// Why a value isn't a `DayMinute`: the rule it broke.
#[derive(Debug, Error)]
#[error("not a minute of the day on a slot, 0 to 1425")]
pub(crate) struct InvalidDayMinute;

impl TryFrom<u16> for DayMinute {
    type Error = InvalidDayMinute;

    fn try_from(minute: u16) -> Result<Self, Self::Error> {
        if minute >= MINUTES_PER_DAY || !minute.is_multiple_of(MINUTES_PER_SLOT) {
            return Err(InvalidDayMinute);
        }

        Ok(Self(minute))
    }
}

impl From<DayMinute> for u16 {
    fn from(minute: DayMinute) -> Self {
        minute.0
    }
}

/// How long a block is: minutes on a slot, 15 to 1440.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u16", into = "u16")]
pub(crate) struct Length(NonZeroU16);

/// Why a value isn't a `Length`: the rule it broke.
#[derive(Debug, Error)]
#[error("not a length in minutes on a slot, 15 to 1440")]
pub(crate) struct InvalidLength;

impl TryFrom<u16> for Length {
    type Error = InvalidLength;

    fn try_from(length: u16) -> Result<Self, Self::Error> {
        NonZeroU16::new(length)
            .filter(|length| {
                (MINUTES_PER_SLOT..=MINUTES_PER_DAY).contains(&length.get())
                    && length.get().is_multiple_of(MINUTES_PER_SLOT)
            })
            .map(Self)
            .ok_or(InvalidLength)
    }
}

impl From<Length> for u16 {
    fn from(length: Length) -> Self {
        length.0.get()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct BlockTime {
    pub(crate) day: DayIndex,
    pub(crate) start: DayMinute,
    pub(crate) length: Length,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BlockExistence {
    pub(crate) activity_id: ActivityId,
    pub(crate) is_deleted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Block {
    pub(crate) id: BlockId,
    pub(crate) time: Register<BlockTime>,
    pub(crate) existence: Register<BlockExistence>,
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn keeps_a_time_on_the_week() {
        assert!(DayIndex::try_from(6).is_ok());
        assert!(DayIndex::try_from(7).is_err());
        assert!(DayMinute::try_from(0).is_ok());
        assert!(DayMinute::try_from(1425).is_ok());
        assert!(DayMinute::try_from(1440).is_err());
        assert!(DayMinute::try_from(607).is_err());
        assert!(Length::try_from(15).is_ok());
        assert!(Length::try_from(1440).is_ok());
        assert!(Length::try_from(0).is_err());
        assert!(Length::try_from(1455).is_err());
        assert!(Length::try_from(52).is_err());
    }

    #[test]
    fn keeps_an_id_of_1_to_40_characters() {
        assert!(BlockId::try_from("b".repeat(40)).is_ok());
        assert!(BlockId::try_from("b".repeat(41)).is_err());
        assert!(BlockId::try_from(String::new()).is_err());
    }
}
