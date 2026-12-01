//! The messages as the app hands them to the codec and gets them back: JSON in the shape
//! src/sync/message.ts parses, field for field. Every value with a rule is a type of its own that
//! checks the rule as it's read, from JSON or from the wire, the way the app checks it (see What is
//! received is checked in docs/spec/merge.md), so a message no app could have written is refused
//! here, before the app sees it.

pub(crate) mod activity;
pub(crate) mod block;
pub(crate) mod device;
pub(crate) mod name;
pub(crate) mod settings;
mod week;

use std::fmt;
use std::num::NonZeroU8;

use serde::de::{self, SeqAccess, Visitor};
use serde::ser::SerializeTuple;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use thiserror::Error;

use crate::hexadecimal;
use crate::stamp::Stamp;
use activity::Activity;
use block::Block;
use device::{Device, Relay};
use name::Name;
use settings::Settings;

/// A value with the stamp it was written with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Register<Value> {
    pub(crate) value: Value,
    pub(crate) stamp: Stamp,
}

/// The highest change number: 2^53 − 1, so that every implementation holds a counter exactly, those
/// whose numbers are 64-bit floating point among them.
const MAX_CHANGE_NUMBER: u64 = (1 << 53) - 1;

/// A value of a device's counter, which numbers its changes: a whole number from 0 to
/// `MAX_CHANGE_NUMBER` (see `ChangeNumber` in src/sync/origin.ts).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u64", into = "u64")]
pub(crate) struct ChangeNumber(u64);

/// Why a value isn't a `ChangeNumber`: the rule it broke.
#[derive(Debug, Error)]
#[error("not a change number, 0 to 2^53 - 1")]
pub(crate) struct InvalidChangeNumber;

impl TryFrom<u64> for ChangeNumber {
    type Error = InvalidChangeNumber;

    fn try_from(number: u64) -> Result<Self, Self::Error> {
        if number > MAX_CHANGE_NUMBER {
            return Err(InvalidChangeNumber);
        }

        Ok(Self(number))
    }
}

impl From<ChangeNumber> for u64 {
    fn from(number: ChangeNumber) -> Self {
        number.0
    }
}

/// `LENGTH` bytes, such as a key: in JSON (human-readable) their lowercase hexadecimal text, on the
/// wire the bytes themselves.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Bytes<const LENGTH: usize>(pub(crate) [u8; LENGTH]);

impl<const LENGTH: usize> Default for Bytes<LENGTH> {
    fn default() -> Self {
        Self([0; LENGTH])
    }
}

impl<const LENGTH: usize> Serialize for Bytes<LENGTH> {
    fn serialize<Writer: Serializer>(
        &self,
        serializer: Writer,
    ) -> Result<Writer::Ok, Writer::Error> {
        if serializer.is_human_readable() {
            return serializer.serialize_str(&hexadecimal::encode(&self.0));
        }

        let mut tuple = serializer.serialize_tuple(LENGTH)?;
        for byte in &self.0 {
            tuple.serialize_element(byte)?;
        }
        tuple.end()
    }
}

/// Reads `LENGTH` bytes from the wire, as a tuple, the way serde writes an array.
struct BytesVisitor<const LENGTH: usize>;

impl<'reader, const LENGTH: usize> Visitor<'reader> for BytesVisitor<LENGTH> {
    type Value = Bytes<LENGTH>;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{LENGTH} bytes")
    }

    fn visit_seq<Sequence: SeqAccess<'reader>>(
        self,
        mut sequence: Sequence,
    ) -> Result<Self::Value, Sequence::Error> {
        let mut bytes = [0; LENGTH];
        for (place, byte) in bytes.iter_mut().enumerate() {
            *byte = sequence
                .next_element()?
                .ok_or_else(|| de::Error::invalid_length(place, &self))?;
        }

        Ok(Bytes(bytes))
    }
}

impl<'reader, const LENGTH: usize> Deserialize<'reader> for Bytes<LENGTH> {
    fn deserialize<Reader: Deserializer<'reader>>(
        deserializer: Reader,
    ) -> Result<Self, Reader::Error> {
        if !deserializer.is_human_readable() {
            return deserializer.deserialize_tuple(LENGTH, BytesVisitor);
        }

        let text = String::deserialize(deserializer)?;
        hexadecimal::decode(&text).map(Bytes).ok_or_else(|| {
            de::Error::custom(format!(
                "not {LENGTH} bytes as lowercase hexadecimal: {text:?}"
            ))
        })
    }
}

/// A group's id: 16 bytes, 32 lowercase hexadecimal digits in JSON.
pub(crate) type GroupId = Bytes<16>;

/// A version of the protocol or of the format of changes: a whole number from 1.
pub(crate) type Version = NonZeroU8;

/// Rows to merge: a change or a snapshot (see `Change` in src/merge/index.ts).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Change {
    /// The format version of changes and snapshots.
    pub(crate) version: Version,
    pub(crate) activities: Box<[Activity]>,
    pub(crate) blocks: Box<[Block]>,
    pub(crate) settings: Option<Settings>,
    pub(crate) devices: Box<[Device]>,
}

/// Why a device refused a connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Reason {
    NotInGroup,
    NewerVersion,
}

/// A new device's proof that it read the code it joins with: an HMAC-SHA256, 32 bytes, 64 lowercase
/// hexadecimal digits in JSON (see Adding a device in docs/spec/self-service.md).
pub(crate) type Proof = Bytes<32>;

/// Why the device a new one joins through declined it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Decline {
    /// The person didn't let it in.
    NotConfirmed,
    /// No code of the device's is open: it expired, was used, or the proof doesn't match it.
    InvalidCode,
}

/// One message between two devices (see The messages in docs/spec/self-service.md).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Message {
    Hello {
        version: Version,
        group_id: GroupId,
        counter: ChangeNumber,
        received: ChangeNumber,
    },
    Rows {
        change: Change,
        up_to: ChangeNumber,
    },
    Have {
        received: ChangeNumber,
    },
    Refused {
        reason: Reason,
    },
    /// A new device asks to join, with the code it read (see Adding a device in
    /// docs/spec/self-service.md). The protocol's version comes first, as in `Hello`.
    Join {
        version: Version,
        name: Name,
        relay: Relay,
        proof: Proof,
    },
    /// The device the new one joins through let it in: the group it's in from now on.
    Admitted {
        group_id: GroupId,
    },
    /// It didn't.
    Declined {
        reason: Decline,
    },
}
