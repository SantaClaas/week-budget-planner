//! An activity's row: its id and its registers, each value checked as the app checks it (see
//! `parseActivity` in src/merge/row.ts).

use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

use super::name::Name;
use super::time::{DAY, SLOT, WEEK};
use super::{Refused, Register};

/// The palette's hues and the shape library's names, as the app has them in
/// src/plan/activity/look.ts. The app's tests check that this file holds the same.
#[derive(Deserialize)]
struct Look {
    hues: Box<[u16]>,
    shapes: Box<[Box<str>]>,
}

#[expect(
    clippy::expect_used,
    reason = "the file is part of the crate, and every test reads it"
)]
static LOOK: LazyLock<Look> =
    LazyLock::new(|| serde_json::from_str(include_str!("../../look.json")).expect("look.json"));

/// An id as the app keeps it: 1 to 40 characters, counted as JavaScript counts a string's length.
fn is_id(text: &str) -> bool {
    (1..=40).contains(&text.encode_utf16().count())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub(crate) struct ActivityId(Box<str>);

impl TryFrom<String> for ActivityId {
    type Error = Refused;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        if !is_id(&text) {
            return Err(Refused("an activity's id, 1 to 40 characters"));
        }

        Ok(Self(text.into()))
    }
}

impl From<ActivityId> for String {
    fn from(id: ActivityId) -> Self {
        id.0.into()
    }
}

/// One of the palette's hues.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u16", into = "u16")]
pub(crate) struct Hue(u16);

impl TryFrom<u16> for Hue {
    type Error = Refused;

    fn try_from(hue: u16) -> Result<Self, Self::Error> {
        if !LOOK.hues.contains(&hue) {
            return Err(Refused("one of the palette's hues"));
        }

        Ok(Self(hue))
    }
}

impl From<Hue> for u16 {
    fn from(hue: Hue) -> Self {
        hue.0
    }
}

/// One of the shape library's names.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub(crate) struct Shape(Box<str>);

impl TryFrom<String> for Shape {
    type Error = Refused;

    fn try_from(name: String) -> Result<Self, Self::Error> {
        if !LOOK.shapes.iter().any(|shape| **shape == *name) {
            return Err(Refused("one of the shape library's names"));
        }

        Ok(Self(name.into()))
    }
}

impl From<Shape> for String {
    fn from(shape: Shape) -> Self {
        shape.0.into()
    }
}

/// An activity's place in the list: 1 to 100 letters and digits, not ending in `0` (see
/// src/merge/order.ts).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub(crate) struct OrderKey(Box<str>);

impl TryFrom<String> for OrderKey {
    type Error = Refused;

    fn try_from(key: String) -> Result<Self, Self::Error> {
        let is_key = (1..=100).contains(&key.len())
            && key.bytes().all(|byte| byte.is_ascii_alphanumeric())
            && !key.ends_with('0');
        if !is_key {
            return Err(Refused(
                "an order key, 1 to 100 letters and digits not ending in 0",
            ));
        }

        Ok(Self(key.into()))
    }
}

impl From<OrderKey> for String {
    fn from(key: OrderKey) -> Self {
        key.0.into()
    }
}

/// Whether an activity's budget counts per week or per day.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Mode {
    Week,
    Day,
}

/// How many days a per-day budget counts: 1 to 7.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub(crate) struct DayCount(u8);

impl TryFrom<u8> for DayCount {
    type Error = Refused;

    fn try_from(days: u8) -> Result<Self, Self::Error> {
        if !(1..=7).contains(&days) {
            return Err(Refused("a number of days, 1 to 7"));
        }

        Ok(Self(days))
    }
}

impl From<DayCount> for u8 {
    fn from(days: DayCount) -> Self {
        days.0
    }
}

/// A budget's fields as they're written, before the limit of the minutes, which depends on the
/// mode, is checked.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct BudgetFields {
    mode: Mode,
    minutes: u16,
    days: DayCount,
}

/// An activity's budget: minutes on a slot, from one slot up to a day per day, or a week per week.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "BudgetFields", into = "BudgetFields")]
pub(crate) struct Budget {
    mode: Mode,
    minutes: u16,
    days: DayCount,
}

impl TryFrom<BudgetFields> for Budget {
    type Error = Refused;

    fn try_from(fields: BudgetFields) -> Result<Self, Self::Error> {
        let most = match fields.mode {
            Mode::Day => DAY,
            Mode::Week => WEEK,
        };
        let minutes = fields.minutes;
        if minutes < SLOT || minutes > most || !minutes.is_multiple_of(SLOT) {
            return Err(Refused(
                "a budget in minutes on a slot, up to a day per day or a week per week",
            ));
        }

        Ok(Self {
            mode: fields.mode,
            minutes,
            days: fields.days,
        })
    }
}

impl From<Budget> for BudgetFields {
    fn from(budget: Budget) -> Self {
        Self {
            mode: budget.mode,
            minutes: budget.minutes,
            days: budget.days,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ActivityExistence {
    pub(crate) is_deleted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Activity {
    pub(crate) id: ActivityId,
    pub(crate) name: Register<Name>,
    pub(crate) hue: Register<Hue>,
    pub(crate) shape: Register<Shape>,
    pub(crate) budget: Register<Budget>,
    pub(crate) order: Register<OrderKey>,
    pub(crate) existence: Register<ActivityExistence>,
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn keeps_an_id_of_1_to_40_characters() {
        assert!(ActivityId::try_from("x".repeat(40)).is_ok());
        assert!(ActivityId::try_from("x".repeat(41)).is_err());
        assert!(ActivityId::try_from(String::new()).is_err());
        // An emoji is two of JavaScript's characters.
        assert!(ActivityId::try_from("🦊".repeat(20)).is_ok());
        assert!(ActivityId::try_from("🦊".repeat(21)).is_err());
    }

    #[test]
    fn keeps_the_palette_and_the_shapes_only() {
        assert!(Hue::try_from(255).is_ok());
        assert!(Hue::try_from(20).is_err());
        assert!(Shape::try_from("cookie-12".to_owned()).is_ok());
        assert!(Shape::try_from("star".to_owned()).is_err());
    }

    #[test]
    fn keeps_an_order_key_not_ending_in_0() {
        assert!(OrderKey::try_from("V".to_owned()).is_ok());
        assert!(OrderKey::try_from(format!("{}z", "0".repeat(99))).is_ok());
        for key in ["", "V0", "a-b", &"z".repeat(101)] {
            assert!(OrderKey::try_from(key.to_owned()).is_err(), "{key:?}");
        }
    }

    #[test]
    fn keeps_a_budget_on_a_slot_within_its_mode() {
        let budget = |mode, minutes, days| {
            Budget::try_from(BudgetFields {
                mode,
                minutes,
                days: DayCount::try_from(days).unwrap(),
            })
        };
        assert!(budget(Mode::Week, 10_080, 7).is_ok());
        assert!(budget(Mode::Day, 1440, 1).is_ok());
        assert!(budget(Mode::Day, 15, 7).is_ok());
        assert!(budget(Mode::Day, 1455, 1).is_err());
        assert!(budget(Mode::Week, 10_095, 1).is_err());
        assert!(budget(Mode::Week, 0, 1).is_err());
        assert!(budget(Mode::Week, 100, 1).is_err());
        assert!(DayCount::try_from(0).is_err());
        assert!(DayCount::try_from(8).is_err());
    }
}
