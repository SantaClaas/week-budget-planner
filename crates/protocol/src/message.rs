//! The messages as the app hands them to the codec and gets them back: JSON in the shape
//! src/sync/message.ts parses, field for field. These types read and write that shape and nothing
//! more. The app checks every value strictly after decoding, as it does every change it receives
//! (see What is received is checked in docs/spec/merge.md), so a value of the right type that is out
//! of the app's range, such as a day 7, passes here and is refused there.

use serde::{Deserialize, Serialize};

/// A value with the stamp it was written with, as the app writes a stamp: text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Register<Value> {
    pub(crate) value: Value,
    pub(crate) stamp: String,
}

/// Whether an activity's budget counts per week or per day.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Mode {
    Week,
    Day,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Budget {
    pub(crate) mode: Mode,
    pub(crate) minutes: u32,
    pub(crate) days: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ActivityExistence {
    pub(crate) is_deleted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Activity {
    pub(crate) id: String,
    pub(crate) name: Register<String>,
    pub(crate) hue: Register<u16>,
    pub(crate) shape: Register<String>,
    pub(crate) budget: Register<Budget>,
    pub(crate) order: Register<String>,
    pub(crate) existence: Register<ActivityExistence>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct BlockTime {
    pub(crate) day: u8,
    pub(crate) start: u16,
    pub(crate) length: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BlockExistence {
    pub(crate) activity_id: String,
    pub(crate) is_deleted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Block {
    pub(crate) id: String,
    pub(crate) time: Register<BlockTime>,
    pub(crate) existence: Register<BlockExistence>,
}

/// The day hours: each end its own register, since the two never conflict.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DayHours {
    pub(crate) start: Register<u8>,
    pub(crate) end: Register<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Settings {
    pub(crate) day_hours: DayHours,
    pub(crate) example_loaded_at: Register<Option<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Identity {
    pub(crate) relay: String,
}

/// Whether a device is in the group.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Status {
    Member,
    Removed,
    Temporary,
}

/// A membership. The proof is always null until the passkey guard comes (see Who may change the
/// group in docs/spec/self-service.md); `()` reads and writes exactly that null.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Membership {
    pub(crate) status: Status,
    pub(crate) proof: (),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Device {
    /// The device's key, as 64 lowercase hexadecimal digits.
    pub(crate) id: String,
    pub(crate) identity: Register<Identity>,
    pub(crate) name: Register<String>,
    pub(crate) membership: Register<Membership>,
}

/// Rows to merge: a change or a snapshot (see `Change` in src/merge/index.ts).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Change {
    /// The format version of changes and snapshots.
    pub(crate) version: u32,
    pub(crate) activities: Vec<Activity>,
    pub(crate) blocks: Vec<Block>,
    pub(crate) settings: Option<Settings>,
    pub(crate) devices: Vec<Device>,
}

/// Why a device refused a connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Reason {
    NotInGroup,
    NewerVersion,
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
        version: u32,
        /// The group's id, as 32 lowercase hexadecimal digits.
        group_id: String,
        counter: u64,
        received: u64,
    },
    Rows {
        change: Change,
        up_to: u64,
    },
    Have {
        received: u64,
    },
    Refused {
        reason: Reason,
    },
}
