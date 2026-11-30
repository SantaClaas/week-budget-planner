//! A stamp, as the app writes it and as the wire holds it (see Stamps and the clock in
//! docs/spec/merge.md): the time in milliseconds as 13 digits, the counter as 6, and the node id,
//! with hyphens between, as in `1763200000000-000003-K7dq9`. The lowest stamp has an empty node id.

use std::fmt::{self, Display};
use std::str::FromStr;

use serde::{Deserialize, Serialize};
use thiserror::Error;

/// The latest time a stamp can hold: 13 digits of milliseconds, which ends in the year 2286.
const MAX_TIME: u64 = 9_999_999_999_999;
/// The highest counter: 6 digits.
const MAX_COUNTER: u32 = 999_999;
/// The longest node id.
const MAX_NODE_CHARACTERS: usize = 40;

/// Why text isn't a stamp.
#[derive(Debug, Error, PartialEq, Eq)]
#[error("not a stamp: {0:?}")]
pub struct Invalid(String);

/// A node id: up to 40 ASCII letters and digits, empty only in the lowest stamp.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub(crate) struct NodeId(Box<str>);

impl TryFrom<String> for NodeId {
    type Error = Invalid;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        text.parse()
    }
}

impl From<NodeId> for String {
    fn from(node: NodeId) -> Self {
        node.0.into()
    }
}

impl FromStr for NodeId {
    type Err = Invalid;

    fn from_str(text: &str) -> Result<Self, Self::Err> {
        let is_valid = text.len() <= MAX_NODE_CHARACTERS
            && text.bytes().all(|byte| byte.is_ascii_alphanumeric());
        if !is_valid {
            return Err(Invalid(text.to_owned()));
        }

        Ok(Self(text.into()))
    }
}

/// A stamp's parts, a hybrid logical clock's value. In JSON it's the text the app writes, read and
/// written through `FromStr` and `Display`, so a stamp the app couldn't have written isn't read at
/// all. The fields are private, so every stamp comes through `new` and is in range.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub(crate) struct Stamp {
    /// Wall clock time in whole milliseconds since the Unix epoch (1970-01-01 00:00:00 UTC), as
    /// JavaScript's `Date.now()` and `Temporal.Instant`'s `epochMilliseconds` count it, from 0 to
    /// `MAX_TIME`. It's the writing node's clock, moved on past every stamp the node has seen, so
    /// it's never behind a stamp it merged.
    time: u64,
    /// Orders stamps of the same millisecond: 0 to `MAX_COUNTER`.
    counter: u32,
    /// The node that wrote it, which breaks a tie between the same time and counter.
    node: NodeId,
}

impl Stamp {
    /// The time: milliseconds since the Unix epoch.
    pub(crate) const fn time(&self) -> u64 {
        self.time
    }

    pub(crate) const fn counter(&self) -> u32 {
        self.counter
    }

    pub(crate) const fn node(&self) -> &NodeId {
        &self.node
    }

    /// The stamp of these parts, when each is in range and only the lowest stamp lacks a node id.
    pub(crate) fn new(time: u64, counter: u32, node: NodeId) -> Result<Self, Invalid> {
        let is_lowest = time == 0 && counter == 0;
        let is_valid =
            time <= MAX_TIME && counter <= MAX_COUNTER && (is_lowest || !node.0.is_empty());
        if !is_valid {
            return Err(Invalid(format!("{time}-{counter}-{}", node.0)));
        }

        Ok(Self {
            time,
            counter,
            node,
        })
    }
}

impl FromStr for Stamp {
    type Err = Invalid;

    fn from_str(text: &str) -> Result<Self, Self::Err> {
        let invalid = || Invalid(text.to_owned());
        let mut parts = text.splitn(3, '-');
        let (Some(time), Some(counter), Some(node)) = (parts.next(), parts.next(), parts.next())
        else {
            return Err(invalid());
        };

        let is_digits = |part: &str, length: usize| {
            part.len() == length && part.bytes().all(|byte| byte.is_ascii_digit())
        };
        if !is_digits(time, 13) || !is_digits(counter, 6) {
            return Err(invalid());
        }

        let time = time.parse().map_err(|_| invalid())?;
        let counter = counter.parse().map_err(|_| invalid())?;
        Self::new(time, counter, node.parse()?)
    }
}

impl TryFrom<String> for Stamp {
    type Error = Invalid;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        text.parse()
    }
}

impl From<Stamp> for String {
    fn from(stamp: Stamp) -> Self {
        stamp.to_string()
    }
}

impl Display for Stamp {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "{:013}-{:06}-{}",
            self.time, self.counter, self.node.0
        )
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn reads_and_writes_a_stamp() {
        let stamp: Stamp = "1763200000000-000003-K7dq9".parse().unwrap();
        assert_eq!(stamp.time(), 1_763_200_000_000);
        assert_eq!(stamp.counter(), 3);
        assert_eq!(*stamp.node(), "K7dq9".parse().unwrap());
        assert_eq!(stamp.to_string(), "1763200000000-000003-K7dq9");
    }

    #[test]
    fn reads_the_lowest_stamp_without_a_node() {
        let lowest: Stamp = "0000000000000-000000-".parse().unwrap();
        assert_eq!(lowest.to_string(), "0000000000000-000000-");
    }

    #[test]
    fn refuses_what_the_app_could_not_have_written() {
        for text in [
            "1763200000000-3-node",
            "176320000000-000003-node",
            "1763200000000-000003-no-hyphen",
            "1763200000000-000003-",
            "1763200000000-000003",
            &format!("1763200000000-000003-{}", "n".repeat(41)),
            "+763200000000-000003-node",
        ] {
            assert!(text.parse::<Stamp>().is_err(), "{text}");
        }
    }

    #[test]
    fn refuses_parts_out_of_range() {
        let node: NodeId = "node".parse().unwrap();
        assert!(Stamp::new(MAX_TIME + 1, 0, node.clone()).is_err());
        assert!(Stamp::new(0, MAX_COUNTER + 1, node).is_err());
        assert!(Stamp::new(1, 0, "".parse().unwrap()).is_err());
        // Only the lowest stamp, time and counter both zero, goes without a node id.
        assert!(Stamp::new(0, 1, "".parse().unwrap()).is_err());
        assert!("0000000000000-000001-".parse::<Stamp>().is_err());
    }

    #[test]
    fn keeps_parts_at_the_ends_of_their_range() {
        let longest = "n".repeat(MAX_NODE_CHARACTERS);
        let stamp = Stamp::new(MAX_TIME, MAX_COUNTER, longest.parse().unwrap()).unwrap();
        assert_eq!(stamp.to_string(), format!("9999999999999-999999-{longest}"));
        assert_eq!(stamp.to_string().parse::<Stamp>().unwrap(), stamp);
    }
}
