//! The messages on the wire, in postcard's 1.0 wire format, a serde format (see The envelope in
//! docs/spec/sync.md, which lists the layout field by field). postcard could write the message types
//! of `crate::message` as they are; the types here are the same with one optimization: **stamps
//! aren't repeated.** A change starts with a table of the node ids and the stamps it uses, in the
//! order its registers first use them, and each register refers to its stamp by its place in the
//! table, a byte or two instead of a stamp's dozen. Everything else comes from the message types
//! themselves: keys are bytes on the wire, and a `Hello` and a change start with their version, so a
//! message from a newer app is told apart before anything in a layout this one doesn't know is read.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::message::activity::{self, ActivityExistence, ActivityId, Budget, Hue, OrderKey, Shape};
use crate::message::block::{self, BlockExistence, BlockId, BlockTime};
use crate::message::device::{self, DeviceKey, Identity, Relay, Status};
use crate::message::name::Name;
use crate::message::settings::{self, DayEnd, DayStart, Instant};
use crate::message::{self, ChangeNumber, Decline, GroupId, Proof, Reason, Register, Version};
use crate::stamp::{self, NodeId};
use crate::{DecodeError, EncodeError};

/// The self-service protocol's version, as in src/sync/message.ts.
const PROTOCOL_VERSION: u8 = 1;
/// The format version of changes and snapshots, as in src/merge/index.ts.
const FORMAT_VERSION: u8 = 1;

/// The place of each message in this module's `Message`, which postcard writes first.
const HELLO: u32 = 0;
const ROWS: u32 = 1;
const JOIN: u32 = 4;

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Stamp {
    /// Milliseconds since the Unix epoch, as in `Stamp`.
    time: u64,
    counter: u32,
    /// The stamp's node id, by its place in the change's table of node ids.
    node: u32,
}

/// A register on the wire: its value, and its stamp by its place in the change's table.
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Reference<Value> {
    value: Value,
    stamp: u32,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Activity {
    id: ActivityId,
    name: Reference<Name>,
    hue: Reference<Hue>,
    shape: Reference<Shape>,
    budget: Reference<Budget>,
    order: Reference<OrderKey>,
    existence: Reference<ActivityExistence>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Block {
    id: BlockId,
    time: Reference<BlockTime>,
    existence: Reference<BlockExistence>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct DayHours {
    start: Reference<DayStart>,
    end: Reference<DayEnd>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Settings {
    day_hours: DayHours,
    example_loaded_at: Reference<Option<Instant>>,
}

/// A membership on the wire. The proof has its place already, so the passkey guard won't need a
/// new layout, but a received one is refused until something can check it.
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Membership {
    status: Status,
    proof: Option<Box<[u8]>>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Device {
    key: DeviceKey,
    identity: Reference<Identity>,
    name: Reference<Name>,
    membership: Reference<Membership>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Change {
    version: Version,
    nodes: Box<[NodeId]>,
    stamps: Box<[Stamp]>,
    activities: Box<[Activity]>,
    blocks: Box<[Block]>,
    settings: Option<Settings>,
    devices: Box<[Device]>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
enum Message {
    Hello {
        version: Version,
        group: GroupId,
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
    Join {
        version: Version,
        name: Name,
        relay: Relay,
        proof: Proof,
    },
    Admitted {
        group: GroupId,
    },
    Declined {
        reason: Decline,
    },
}

/// The table of node ids and stamps a change is encoded with, filled as its registers use them.
#[derive(Default)]
struct Table {
    nodes: Vec<NodeId>,
    stamps: Vec<Stamp>,
    node_places: HashMap<NodeId, u32>,
    stamp_places: HashMap<stamp::Stamp, u32>,
}

impl Table {
    /// The place of a node id in the table, added when it's the first use.
    fn place_node(&mut self, node: &NodeId) -> Result<u32, EncodeError> {
        if let Some(&place) = self.node_places.get(node) {
            return Ok(place);
        }

        let place = u32::try_from(self.nodes.len()).map_err(|_| EncodeError::TooLarge)?;
        self.nodes.push(node.clone());
        self.node_places.insert(node.clone(), place);
        Ok(place)
    }

    /// The place of a stamp in the table, added when it's the first use.
    fn refer(&mut self, stamp: &stamp::Stamp) -> Result<u32, EncodeError> {
        if let Some(&place) = self.stamp_places.get(stamp) {
            return Ok(place);
        }

        let node = self.place_node(stamp.node())?;
        let place = u32::try_from(self.stamps.len()).map_err(|_| EncodeError::TooLarge)?;
        self.stamps.push(Stamp {
            time: stamp.time(),
            counter: stamp.counter(),
            node,
        });
        self.stamp_places.insert(stamp.clone(), place);
        Ok(place)
    }

    fn encode<Value: Clone>(
        &mut self,
        register: &Register<Value>,
    ) -> Result<Reference<Value>, EncodeError> {
        Ok(Reference {
            value: register.value.clone(),
            stamp: self.refer(&register.stamp)?,
        })
    }
}

/// A received change's table, read back into stamps.
struct Stamps(Box<[stamp::Stamp]>);

impl Stamps {
    /// The table's stamps, each checked; its node ids were checked as they were read.
    fn read(nodes: &[NodeId], stamps: &[Stamp]) -> Result<Self, DecodeError> {
        let stamps = stamps
            .iter()
            .map(|stamp| {
                let node = usize::try_from(stamp.node)
                    .ok()
                    .and_then(|place| nodes.get(place))
                    .ok_or(DecodeError::StampReference)?;
                Ok(stamp::Stamp::new(stamp.time, stamp.counter, node.clone())?)
            })
            .collect::<Result<_, DecodeError>>()?;
        Ok(Self(stamps))
    }

    fn decode<Value>(&self, reference: Reference<Value>) -> Result<Register<Value>, DecodeError> {
        let stamp = usize::try_from(reference.stamp)
            .ok()
            .and_then(|place| self.0.get(place))
            .ok_or(DecodeError::StampReference)?;
        Ok(Register {
            value: reference.value,
            stamp: stamp.clone(),
        })
    }
}

fn encode_activity(
    table: &mut Table,
    activity: &activity::Activity,
) -> Result<Activity, EncodeError> {
    Ok(Activity {
        id: activity.id.clone(),
        name: table.encode(&activity.name)?,
        hue: table.encode(&activity.hue)?,
        shape: table.encode(&activity.shape)?,
        budget: table.encode(&activity.budget)?,
        order: table.encode(&activity.order)?,
        existence: table.encode(&activity.existence)?,
    })
}

fn encode_block(table: &mut Table, block: &block::Block) -> Result<Block, EncodeError> {
    Ok(Block {
        id: block.id.clone(),
        time: table.encode(&block.time)?,
        existence: table.encode(&block.existence)?,
    })
}

fn encode_settings(
    table: &mut Table,
    settings: &settings::Settings,
) -> Result<Settings, EncodeError> {
    Ok(Settings {
        day_hours: DayHours {
            start: table.encode(&settings.day_hours.start)?,
            end: table.encode(&settings.day_hours.end)?,
        },
        example_loaded_at: table.encode(&settings.example_loaded_at)?,
    })
}

fn encode_device(table: &mut Table, device: &device::Device) -> Result<Device, EncodeError> {
    let membership = &device.membership;
    Ok(Device {
        key: device.id,
        identity: table.encode(&device.identity)?,
        name: table.encode(&device.name)?,
        membership: Reference {
            value: Membership {
                status: membership.value.status,
                proof: None,
            },
            stamp: table.refer(&membership.stamp)?,
        },
    })
}

fn encode_change(change: &message::Change) -> Result<Change, EncodeError> {
    let mut table = Table::default();
    let activities = change
        .activities
        .iter()
        .map(|activity| encode_activity(&mut table, activity))
        .collect::<Result<_, _>>()?;
    let blocks = change
        .blocks
        .iter()
        .map(|block| encode_block(&mut table, block))
        .collect::<Result<_, _>>()?;
    let settings = change
        .settings
        .as_ref()
        .map(|settings| encode_settings(&mut table, settings))
        .transpose()?;
    let devices = change
        .devices
        .iter()
        .map(|device| encode_device(&mut table, device))
        .collect::<Result<_, _>>()?;
    Ok(Change {
        version: change.version,
        nodes: table.nodes.into(),
        stamps: table.stamps.into(),
        activities,
        blocks,
        settings,
        devices,
    })
}

fn decode_activity(stamps: &Stamps, activity: Activity) -> Result<activity::Activity, DecodeError> {
    Ok(activity::Activity {
        id: activity.id,
        name: stamps.decode(activity.name)?,
        hue: stamps.decode(activity.hue)?,
        shape: stamps.decode(activity.shape)?,
        budget: stamps.decode(activity.budget)?,
        order: stamps.decode(activity.order)?,
        existence: stamps.decode(activity.existence)?,
    })
}

fn decode_block(stamps: &Stamps, block: Block) -> Result<block::Block, DecodeError> {
    Ok(block::Block {
        id: block.id,
        time: stamps.decode(block.time)?,
        existence: stamps.decode(block.existence)?,
    })
}

fn decode_settings(stamps: &Stamps, settings: Settings) -> Result<settings::Settings, DecodeError> {
    Ok(settings::Settings {
        day_hours: settings::DayHours {
            start: stamps.decode(settings.day_hours.start)?,
            end: stamps.decode(settings.day_hours.end)?,
        },
        example_loaded_at: stamps.decode(settings.example_loaded_at)?,
    })
}

fn decode_device(stamps: &Stamps, device: Device) -> Result<device::Device, DecodeError> {
    let membership = stamps.decode(device.membership)?;
    if membership.value.proof.is_some() {
        return Err(DecodeError::Proof);
    }

    Ok(device::Device {
        id: device.key,
        identity: stamps.decode(device.identity)?,
        name: stamps.decode(device.name)?,
        membership: Register {
            value: device::Membership {
                status: membership.value.status,
                proof: (),
            },
            stamp: membership.stamp,
        },
    })
}

fn decode_change(change: Change) -> Result<message::Change, DecodeError> {
    let stamps = Stamps::read(&change.nodes, &change.stamps)?;
    Ok(message::Change {
        version: change.version,
        activities: change
            .activities
            .into_iter()
            .map(|activity| decode_activity(&stamps, activity))
            .collect::<Result<_, _>>()?,
        blocks: change
            .blocks
            .into_iter()
            .map(|block| decode_block(&stamps, block))
            .collect::<Result<_, _>>()?,
        settings: change
            .settings
            .map(|settings| decode_settings(&stamps, settings))
            .transpose()?,
        devices: change
            .devices
            .into_iter()
            .map(|device| decode_device(&stamps, device))
            .collect::<Result<_, _>>()?,
    })
}

fn encode_message(message: &message::Message) -> Result<Message, EncodeError> {
    Ok(match message {
        message::Message::Hello {
            version,
            group_id,
            counter,
            received,
        } => Message::Hello {
            version: *version,
            group: *group_id,
            counter: *counter,
            received: *received,
        },
        message::Message::Rows { change, up_to } => Message::Rows {
            change: encode_change(change)?,
            up_to: *up_to,
        },
        message::Message::Have { received } => Message::Have {
            received: *received,
        },
        message::Message::Refused { reason } => Message::Refused { reason: *reason },
        message::Message::Join {
            version,
            name,
            relay,
            proof,
        } => Message::Join {
            version: *version,
            name: name.clone(),
            relay: relay.clone(),
            proof: *proof,
        },
        message::Message::Admitted { group_id } => Message::Admitted { group: *group_id },
        message::Message::Declined { reason } => Message::Declined { reason: *reason },
    })
}

fn decode_message(message: Message) -> Result<message::Message, DecodeError> {
    Ok(match message {
        Message::Hello {
            version,
            group,
            counter,
            received,
        } => message::Message::Hello {
            version,
            group_id: group,
            counter,
            received,
        },
        Message::Rows { change, up_to } => message::Message::Rows {
            change: decode_change(change)?,
            up_to,
        },
        Message::Have { received } => message::Message::Have { received },
        Message::Refused { reason } => message::Message::Refused { reason },
        Message::Join {
            version,
            name,
            relay,
            proof,
        } => message::Message::Join {
            version,
            name,
            relay,
            proof,
        },
        Message::Admitted { group } => message::Message::Admitted { group_id: group },
        Message::Declined { reason } => message::Message::Declined { reason },
    })
}

/// Refuses a `Hello`, a `Join` or a `Rows` from a newer app by the version that comes first, before reading
/// a layout this app may not know.
fn check_version(bytes: &[u8]) -> Result<(), DecodeError> {
    let (tag, rest) = postcard::take_from_bytes::<u32>(bytes)?;
    let ours = match tag {
        HELLO | JOIN => PROTOCOL_VERSION,
        ROWS => FORMAT_VERSION,
        _ => return Ok(()),
    };
    let (version, _) = postcard::take_from_bytes::<u8>(rest)?;
    if version > ours {
        return Err(DecodeError::NewerVersion);
    }

    Ok(())
}

/// A message's bytes.
pub(crate) fn encode(message: &message::Message) -> Result<Vec<u8>, EncodeError> {
    postcard::to_allocvec(&encode_message(message)?).map_err(EncodeError::Write)
}

/// A message read from its bytes, all of them.
pub(crate) fn decode(bytes: &[u8]) -> Result<message::Message, DecodeError> {
    check_version(bytes)?;
    let (message, rest) = postcard::take_from_bytes::<Message>(bytes)?;
    if !rest.is_empty() {
        return Err(DecodeError::TrailingBytes);
    }

    decode_message(message)
}

#[cfg(test)]
mod test {
    use serde_json::{Value, json};

    use super::*;

    /// The test vectors: messages with their exact bytes, and bytes that must be refused, with why.
    /// `UPDATE_TEST_VECTORS=1 cargo test --locked -p week-budget-planner-protocol` writes them anew from
    /// `build_vectors`, for a deliberate change of the layout; otherwise the tests check against them.
    const VECTORS_PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/test-vectors.json");

    /// The highest change number, 2^53 − 1, which a counter can't pass.
    const MAX_COUNTER: u64 = (1 << 53) - 1;

    const LOWEST: &str = "0000000000000-000000-";
    const PHONE: &str = "1763200000000-000003-phone";
    const LAPTOP: &str = "1763200000001-000000-laptop";

    fn build_full_change() -> Value {
        json!({
            "version": 1,
            "activities": [{
                "id": "gym",
                "name": { "value": "Gym", "stamp": LOWEST },
                "hue": { "value": 28, "stamp": LOWEST },
                "shape": { "value": "heart", "stamp": LOWEST },
                "budget": {
                    "value": { "mode": "day", "minutes": 90, "days": 3 },
                    "stamp": LOWEST
                },
                "order": { "value": "N", "stamp": LOWEST },
                "existence": { "value": { "isDeleted": true }, "stamp": PHONE }
            }, {
                "id": "work",
                "name": { "value": "Work", "stamp": PHONE },
                "hue": { "value": 78, "stamp": LOWEST },
                "shape": { "value": "square", "stamp": LOWEST },
                "budget": {
                    "value": { "mode": "week", "minutes": 720, "days": 5 },
                    "stamp": LOWEST
                },
                "order": { "value": "V", "stamp": PHONE },
                "existence": { "value": { "isDeleted": false }, "stamp": LOWEST }
            }],
            "blocks": [{
                "id": "b1",
                "time": { "value": { "day": 0, "start": 600, "length": 90 }, "stamp": LAPTOP },
                "existence": {
                    "value": { "activityId": "work", "isDeleted": false },
                    "stamp": LAPTOP
                }
            }],
            "settings": {
                "dayHours": {
                    "start": { "value": 7, "stamp": LOWEST },
                    "end": { "value": 22, "stamp": PHONE }
                },
                "exampleLoadedAt": { "value": "2026-11-15T10:00:00Z", "stamp": PHONE }
            },
            "devices": [{
                "id": "0123456789abcdef".repeat(4),
                "identity": { "value": { "relay": "https://relay.example/" }, "stamp": LAPTOP },
                "name": { "value": "Firefox on Linux", "stamp": LAPTOP },
                "membership": { "value": { "status": "member", "proof": null }, "stamp": LAPTOP }
            }, {
                "id": "a".repeat(64),
                "identity": { "value": { "relay": "https://relay.example/" }, "stamp": PHONE },
                "name": { "value": "Old phone", "stamp": PHONE },
                "membership": { "value": { "status": "removed", "proof": null }, "stamp": PHONE }
            }, {
                "id": "b".repeat(64),
                "identity": { "value": { "relay": "https://relay.example/" }, "stamp": LAPTOP },
                "name": { "value": "Library computer", "stamp": LAPTOP },
                "membership": {
                    "value": { "status": "temporary", "proof": null },
                    "stamp": LAPTOP
                }
            }]
        })
    }

    fn build_valid_messages() -> Vec<(&'static str, Value)> {
        let empty = json!({
            "version": 1, "activities": [], "blocks": [], "settings": null, "devices": []
        });
        vec![
            (
                "hello",
                json!({
                    "type": "hello",
                    "version": 1,
                    "groupId": "0123456789abcdef0123456789abcdef",
                    "counter": 12,
                    "received": 7
                }),
            ),
            ("have", json!({ "type": "have", "received": 300 })),
            (
                "have, at the highest change number",
                json!({ "type": "have", "received": MAX_COUNTER }),
            ),
            (
                "refused, not in the group",
                json!({ "type": "refused", "reason": "not-in-group" }),
            ),
            (
                "refused, a newer version is needed",
                json!({ "type": "refused", "reason": "newer-version" }),
            ),
            (
                "join",
                json!({
                    "type": "join",
                    "version": 1,
                    "name": "Firefox on Linux",
                    "relay": "https://relay.example/",
                    "proof": "ab".repeat(32),
                }),
            ),
            (
                "admitted",
                json!({ "type": "admitted", "groupId": "0123456789abcdef0123456789abcdef" }),
            ),
            (
                "declined, not confirmed",
                json!({ "type": "declined", "reason": "not-confirmed" }),
            ),
            (
                "declined, an invalid code",
                json!({ "type": "declined", "reason": "invalid-code" }),
            ),
            (
                "rows with an empty change",
                json!({ "type": "rows", "change": empty, "upTo": 0 }),
            ),
            (
                "rows with every kind of row, sharing stamps",
                json!({ "type": "rows", "change": build_full_change(), "upTo": 34 }),
            ),
            (
                "rows with the settings of a plan without an example week",
                json!({
                    "type": "rows",
                    "change": {
                        "version": 1,
                        "activities": [],
                        "blocks": [],
                        "settings": {
                            "dayHours": {
                                "start": { "value": 0, "stamp": LOWEST },
                                "end": { "value": 24, "stamp": LOWEST }
                            },
                            "exampleLoadedAt": { "value": null, "stamp": PHONE }
                        },
                        "devices": []
                    },
                    "upTo": 2
                }),
            ),
        ]
    }

    fn encode_value(message: &Value) -> Vec<u8> {
        crate::encode(&message.to_string()).unwrap()
    }

    /// A change on the wire whose one block's register is changed by `alter`, for bytes no app writes.
    fn encode_altered_rows(alter: impl FnOnce(&mut Change)) -> Vec<u8> {
        let full = build_full_change();
        let message: message::Message =
            serde_json::from_value(json!({ "type": "rows", "change": full, "upTo": 1 })).unwrap();
        let Message::Rows { mut change, up_to } = encode_message(&message).unwrap() else {
            unreachable!("a Rows message encodes as one");
        };
        alter(&mut change);
        postcard::to_allocvec(&Message::Rows { change, up_to }).unwrap()
    }

    /// Raw fields as postcard writes them.
    fn write(fields: &impl Serialize) -> Vec<u8> {
        postcard::to_allocvec(fields).unwrap()
    }

    fn build_invalid_bytes() -> Vec<(&'static str, Vec<u8>, &'static str)> {
        let messages = build_valid_messages();
        let find =
            |name: &str| encode_value(&messages.iter().find(|(each, _)| *each == name).unwrap().1);
        let mut trailing = find("have");
        trailing.push(0);
        let mut truncated = find("rows with every kind of row, sharing stamps");
        truncated.pop();
        // The types can't hold what no app writes, so these are written as the layout's raw fields:
        // a message's place, then its fields in order.
        let past_javascript = write(&(2_u32, MAX_COUNTER + 1));
        let hello =
            |counter: u64, received: u64| write(&(0_u32, 1_u8, [0_u8; 16], counter, received));
        // A Rows with an empty change: its version, four empty lists around no settings, and upTo.
        let empty_rows = write(&(
            1_u32,
            1_u8,
            0_u8,
            0_u8,
            0_u8,
            0_u8,
            0_u8,
            0_u8,
            MAX_COUNTER + 1,
        ));
        let mut invalid_node = find("rows with every kind of row, sharing stamps");
        let place = invalid_node
            .windows(5)
            .position(|window| window == b"phone")
            .unwrap();
        invalid_node[place + 3] = b'!';
        vec![
            // What follows the version is no layout this one knows, so the version alone refuses it.
            (
                "a hello from a newer protocol",
                vec![0, 2, 0xff],
                "newer-version",
            ),
            (
                "rows with a change of a newer format",
                vec![1, 2, 0xff],
                "newer-version",
            ),
            (
                "a join from a newer protocol",
                vec![4, 2, 0xff],
                "newer-version",
            ),
            ("a byte after the message", trailing, "trailing-bytes"),
            ("a message cut short", truncated, "unreadable"),
            (
                "a message this protocol doesn't have",
                vec![9],
                "unreadable",
            ),
            (
                "a counter past the highest change number",
                past_javascript,
                "unreadable",
            ),
            (
                "a hello with a counter past the highest change number",
                hello(MAX_COUNTER + 1, 0),
                "unreadable",
            ),
            (
                "a hello having received past the highest change number",
                hello(0, MAX_COUNTER + 1),
                "unreadable",
            ),
            (
                "rows up to a counter past the highest change number",
                empty_rows,
                "unreadable",
            ),
            ("a node id no app writes", invalid_node, "unreadable"),
            (
                "a register referring past the table",
                encode_altered_rows(|change| change.blocks[0].time.stamp = 9),
                "stamp-reference",
            ),
            (
                "a stamp referring past the node ids",
                encode_altered_rows(|change| change.stamps[0].node = 9),
                "stamp-reference",
            ),
            (
                "a stamp with a counter out of range",
                encode_altered_rows(|change| change.stamps[1].counter = 1_000_000),
                "stamp",
            ),
            (
                "a membership with a proof",
                encode_altered_rows(|change| {
                    change.devices[0].membership.value.proof = Some(Box::new([1, 2, 3]));
                }),
                "proof",
            ),
        ]
    }

    fn build_vectors() -> Value {
        let valid: Vec<Value> = build_valid_messages()
            .into_iter()
            .map(|(name, message)| {
                let bytes = crate::hexadecimal::encode(&encode_value(&message));
                json!({ "name": name, "message": message, "bytes": bytes })
            })
            .collect();
        let invalid: Vec<Value> = build_invalid_bytes()
            .into_iter()
            .map(|(name, bytes, problem)| {
                json!({ "name": name, "bytes": crate::hexadecimal::encode(&bytes), "problem": problem })
            })
            .collect();
        json!({ "valid": valid, "invalid": invalid })
    }

    fn read_hexadecimal(text: &str) -> Vec<u8> {
        let (pairs, rest) = text.as_bytes().as_chunks::<2>();
        assert!(rest.is_empty(), "odd hexadecimal: {text}");
        pairs
            .iter()
            .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
            .collect()
    }

    fn name_problem(error: &DecodeError) -> &'static str {
        match error {
            DecodeError::Unreadable(_) => "unreadable",
            DecodeError::NewerVersion => "newer-version",
            DecodeError::TrailingBytes => "trailing-bytes",
            DecodeError::Stamp(_) => "stamp",
            DecodeError::StampReference => "stamp-reference",
            DecodeError::Proof => "proof",
            DecodeError::Write(_) => "write",
        }
    }

    /// The vectors, written anew first when asked, once for all the tests running in parallel.
    fn read_vectors() -> &'static Value {
        static VECTORS: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
        VECTORS.get_or_init(|| {
            if std::env::var_os("UPDATE_TEST_VECTORS").is_some() {
                let text = serde_json::to_string_pretty(&build_vectors()).unwrap();
                std::fs::write(VECTORS_PATH, format!("{text}\n")).unwrap();
            }

            serde_json::from_str(&std::fs::read_to_string(VECTORS_PATH).unwrap()).unwrap()
        })
    }

    #[test]
    fn encodes_and_decodes_each_vector_exactly() {
        let vectors = read_vectors();
        for vector in vectors["valid"].as_array().unwrap() {
            let name = &vector["name"];
            let bytes = read_hexadecimal(vector["bytes"].as_str().unwrap());
            assert_eq!(encode_value(&vector["message"]), bytes, "encoding {name}");
            let decoded: Value = serde_json::from_str(&crate::decode(&bytes).unwrap()).unwrap();
            assert_eq!(decoded, vector["message"], "decoding {name}");
        }
    }

    #[test]
    fn refuses_each_invalid_vector_for_its_reason() {
        let vectors = read_vectors();
        for vector in vectors["invalid"].as_array().unwrap() {
            let bytes = read_hexadecimal(vector["bytes"].as_str().unwrap());
            let error = crate::decode(&bytes).unwrap_err();
            assert_eq!(
                name_problem(&error),
                vector["problem"],
                "{}",
                vector["name"]
            );
        }
    }

    #[test]
    fn the_vectors_are_what_the_encoder_writes() {
        assert_eq!(read_vectors(), &build_vectors());
    }

    #[test]
    fn writes_each_message_with_its_place_first() {
        let number = |value| ChangeNumber::try_from(value).unwrap();
        let hello = Message::Hello {
            version: Version::MIN,
            group: GroupId::default(),
            counter: number(0),
            received: number(0),
        };
        let have = Message::Have {
            received: number(300),
        };
        assert_eq!(postcard::to_allocvec(&hello).unwrap()[0], 0);
        assert_eq!(postcard::to_allocvec(&have).unwrap(), [2, 0xac, 0x02]);
    }

    #[test]
    fn writes_a_stamp_once_however_often_it_is_used() {
        let mut table = Table::default();
        let phone: stamp::Stamp = PHONE.parse().unwrap();
        let laptop: stamp::Stamp = LAPTOP.parse().unwrap();
        let first = table.refer(&phone).unwrap();
        let again = table.refer(&phone).unwrap();
        let other = table.refer(&laptop).unwrap();
        assert_eq!((first, again, other), (0, 0, 1));
        let nodes: Vec<String> = table.nodes.into_iter().map(String::from).collect();
        assert_eq!(nodes, ["phone", "laptop"]);
        assert_eq!(table.stamps.len(), 2);
    }

    #[test]
    fn refuses_json_the_app_would_not_write() {
        for message in [
            json!({ "type": "have", "received": 1, "extra": true }),
            json!({ "type": "have", "received": -1 }),
            json!({ "type": "have", "received": 1.5 }),
            json!({ "type": "goodbye" }),
            json!({ "type": "hello", "version": 1, "groupId": "ABC", "counter": 0, "received": 0 }),
            json!({ "type": "have", "received": MAX_COUNTER + 1 }),
            json!({
                "type": "hello",
                "version": 1,
                "groupId": "0".repeat(32),
                "counter": MAX_COUNTER + 1,
                "received": 0
            }),
            json!({
                "type": "hello",
                "version": 1,
                "groupId": "0".repeat(32),
                "counter": 0,
                "received": MAX_COUNTER + 1
            }),
            json!({
                "type": "rows",
                "change": {
                    "version": 1, "activities": [], "blocks": [], "settings": null, "devices": []
                },
                "upTo": MAX_COUNTER + 1
            }),
        ] {
            assert!(crate::encode(&message.to_string()).is_err(), "{message}");
        }
    }
}
