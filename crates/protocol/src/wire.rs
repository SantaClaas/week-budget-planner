//! The messages on the wire, in postcard's 1.0 wire format (see The envelope in
//! docs/spec/sync.md, which lists the layout field by field). The values are the same as the app's,
//! with three differences:
//!
//! - **Stamps aren't repeated.** A change starts with a table of the node ids and the stamps it
//!   uses, in the order its registers first use them, and each register refers to its stamp by its
//!   place in the table.
//! - **Keys are bytes:** a group's id is its 16 bytes and a device's key its 32, not their
//!   hexadecimal text.
//! - **A version comes first.** A `Hello` starts with the protocol's version and a `Rows` with its
//!   change's format version, so a message from a newer app is told apart before anything in a
//!   layout this one doesn't know is read.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::Error;
use crate::message::{
    Activity, ActivityExistence, Block, BlockExistence, BlockTime, Budget, Change, DayHours,
    Device, Identity, Membership, Message, Reason, Register, Settings, Status,
};
use crate::stamp::{Node, Stamp};

/// The self-service protocol's version, as in src/sync/message.ts.
const PROTOCOL_VERSION: u32 = 1;
/// The format version of changes and snapshots, as in src/merge/index.ts.
const FORMAT_VERSION: u32 = 1;
/// The highest whole number JavaScript holds exactly, which a counter can't pass.
const MAX_COUNTER: u64 = (1 << 53) - 1;

/// The place of each message in `WireMessage`, which postcard writes first.
const HELLO: u32 = 0;
const ROWS: u32 = 1;

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct WireStamp {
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
struct WireActivity {
    id: String,
    name: Reference<String>,
    hue: Reference<u16>,
    shape: Reference<String>,
    budget: Reference<Budget>,
    order: Reference<String>,
    existence: Reference<ActivityExistence>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct WireBlock {
    id: String,
    time: Reference<BlockTime>,
    existence: Reference<BlockExistence>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct WireDayHours {
    start: Reference<u8>,
    end: Reference<u8>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct WireSettings {
    day_hours: WireDayHours,
    example_loaded_at: Reference<Option<String>>,
}

/// A membership on the wire. The proof has its place already, so the passkey guard won't need a
/// new layout, but a received one is refused until something can check it.
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct WireMembership {
    status: Status,
    proof: Option<Vec<u8>>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct WireDevice {
    key: [u8; 32],
    identity: Reference<Identity>,
    name: Reference<String>,
    membership: Reference<WireMembership>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct WireChange {
    version: u32,
    nodes: Vec<String>,
    stamps: Vec<WireStamp>,
    activities: Vec<WireActivity>,
    blocks: Vec<WireBlock>,
    settings: Option<WireSettings>,
    devices: Vec<WireDevice>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
enum WireMessage {
    Hello {
        version: u32,
        group: [u8; 16],
        counter: u64,
        received: u64,
    },
    Rows {
        change: WireChange,
        up_to: u64,
    },
    Have {
        received: u64,
    },
    Refused {
        reason: Reason,
    },
}

/// The counter, when JavaScript holds it exactly.
fn check_counter(counter: u64) -> Result<u64, Error> {
    if counter > MAX_COUNTER {
        return Err(Error::Counter);
    }

    Ok(counter)
}

/// The bytes of lowercase hexadecimal text, as the app writes a key or a group's id.
fn decode_hexadecimal<const LENGTH: usize>(
    text: &str,
    what: &'static str,
) -> Result<[u8; LENGTH], Error> {
    let is_lowercase = text
        .bytes()
        .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte));
    if text.len() != LENGTH * 2 || !is_lowercase {
        return Err(Error::Hexadecimal(what));
    }

    let mut bytes = [0; LENGTH];
    let (pairs, _) = text.as_bytes().as_chunks::<2>();
    for (byte, pair) in bytes.iter_mut().zip(pairs) {
        // Two hexadecimal digits, checked above, so the pair is text and a byte.
        let digits = std::str::from_utf8(pair).map_err(|_| Error::Hexadecimal(what))?;
        *byte = u8::from_str_radix(digits, 16).map_err(|_| Error::Hexadecimal(what))?;
    }

    Ok(bytes)
}

/// The hexadecimal digits, by their value.
const HEXADECIMAL_DIGITS: &[u8; 16] = b"0123456789abcdef";

fn encode_hexadecimal(bytes: &[u8]) -> String {
    let mut text = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        text.push(char::from(HEXADECIMAL_DIGITS[usize::from(byte >> 4)]));
        text.push(char::from(HEXADECIMAL_DIGITS[usize::from(byte & 0x0f)]));
    }

    text
}

/// The table of node ids and stamps a change is encoded with, filled as its registers use them.
#[derive(Default)]
struct Table {
    nodes: Vec<String>,
    stamps: Vec<WireStamp>,
    node_places: HashMap<String, u32>,
    stamp_places: HashMap<String, u32>,
}

impl Table {
    /// The place of a node id in the table, added when it's the first use.
    fn place_node(&mut self, node: &str) -> Result<u32, Error> {
        if let Some(&place) = self.node_places.get(node) {
            return Ok(place);
        }

        let place = u32::try_from(self.nodes.len()).map_err(|_| Error::TooLarge)?;
        self.nodes.push(node.to_owned());
        self.node_places.insert(node.to_owned(), place);
        Ok(place)
    }

    /// The place of a stamp in the table, added when it's the first use.
    fn refer(&mut self, text: &str) -> Result<u32, Error> {
        if let Some(&place) = self.stamp_places.get(text) {
            return Ok(place);
        }

        let stamp: Stamp = text.parse()?;
        let node = self.place_node(stamp.node.as_str())?;
        let place = u32::try_from(self.stamps.len()).map_err(|_| Error::TooLarge)?;
        self.stamps.push(WireStamp {
            time: stamp.time,
            counter: stamp.counter,
            node,
        });
        self.stamp_places.insert(text.to_owned(), place);
        Ok(place)
    }

    fn encode<Value: Clone>(
        &mut self,
        register: &Register<Value>,
    ) -> Result<Reference<Value>, Error> {
        Ok(Reference {
            value: register.value.clone(),
            stamp: self.refer(&register.stamp)?,
        })
    }
}

/// A received change's table, read back into stamps as the app writes them.
struct Stamps(Vec<String>);

impl Stamps {
    /// The stamps of the table, each checked, and every node id in it, also one no stamp uses.
    fn read(nodes: &[String], stamps: &[WireStamp]) -> Result<Self, Error> {
        let nodes = nodes
            .iter()
            .map(|text| text.parse())
            .collect::<Result<Vec<Node>, _>>()?;
        let mut texts = Vec::with_capacity(stamps.len());
        for stamp in stamps {
            let node = usize::try_from(stamp.node)
                .ok()
                .and_then(|place| nodes.get(place))
                .ok_or(Error::StampReference)?;
            texts.push(Stamp::new(stamp.time, stamp.counter, node.clone())?.to_string());
        }

        Ok(Self(texts))
    }

    fn decode<Value>(&self, reference: Reference<Value>) -> Result<Register<Value>, Error> {
        let stamp = usize::try_from(reference.stamp)
            .ok()
            .and_then(|place| self.0.get(place))
            .ok_or(Error::StampReference)?;
        Ok(Register {
            value: reference.value,
            stamp: stamp.clone(),
        })
    }
}

fn encode_activity(table: &mut Table, activity: &Activity) -> Result<WireActivity, Error> {
    Ok(WireActivity {
        id: activity.id.clone(),
        name: table.encode(&activity.name)?,
        hue: table.encode(&activity.hue)?,
        shape: table.encode(&activity.shape)?,
        budget: table.encode(&activity.budget)?,
        order: table.encode(&activity.order)?,
        existence: table.encode(&activity.existence)?,
    })
}

fn encode_block(table: &mut Table, block: &Block) -> Result<WireBlock, Error> {
    Ok(WireBlock {
        id: block.id.clone(),
        time: table.encode(&block.time)?,
        existence: table.encode(&block.existence)?,
    })
}

fn encode_settings(table: &mut Table, settings: &Settings) -> Result<WireSettings, Error> {
    Ok(WireSettings {
        day_hours: WireDayHours {
            start: table.encode(&settings.day_hours.start)?,
            end: table.encode(&settings.day_hours.end)?,
        },
        example_loaded_at: table.encode(&settings.example_loaded_at)?,
    })
}

fn encode_device(table: &mut Table, device: &Device) -> Result<WireDevice, Error> {
    let membership = &device.membership;
    Ok(WireDevice {
        key: decode_hexadecimal(&device.id, "device key")?,
        identity: table.encode(&device.identity)?,
        name: table.encode(&device.name)?,
        membership: Reference {
            value: WireMembership {
                status: membership.value.status,
                proof: None,
            },
            stamp: table.refer(&membership.stamp)?,
        },
    })
}

fn encode_change(change: &Change) -> Result<WireChange, Error> {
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
    Ok(WireChange {
        version: change.version,
        nodes: table.nodes,
        stamps: table.stamps,
        activities,
        blocks,
        settings,
        devices,
    })
}

fn decode_activity(stamps: &Stamps, activity: WireActivity) -> Result<Activity, Error> {
    Ok(Activity {
        id: activity.id,
        name: stamps.decode(activity.name)?,
        hue: stamps.decode(activity.hue)?,
        shape: stamps.decode(activity.shape)?,
        budget: stamps.decode(activity.budget)?,
        order: stamps.decode(activity.order)?,
        existence: stamps.decode(activity.existence)?,
    })
}

fn decode_block(stamps: &Stamps, block: WireBlock) -> Result<Block, Error> {
    Ok(Block {
        id: block.id,
        time: stamps.decode(block.time)?,
        existence: stamps.decode(block.existence)?,
    })
}

fn decode_settings(stamps: &Stamps, settings: WireSettings) -> Result<Settings, Error> {
    Ok(Settings {
        day_hours: DayHours {
            start: stamps.decode(settings.day_hours.start)?,
            end: stamps.decode(settings.day_hours.end)?,
        },
        example_loaded_at: stamps.decode(settings.example_loaded_at)?,
    })
}

fn decode_device(stamps: &Stamps, device: WireDevice) -> Result<Device, Error> {
    let membership = stamps.decode(device.membership)?;
    if membership.value.proof.is_some() {
        return Err(Error::Proof);
    }

    Ok(Device {
        id: encode_hexadecimal(&device.key),
        identity: stamps.decode(device.identity)?,
        name: stamps.decode(device.name)?,
        membership: Register {
            value: Membership {
                status: membership.value.status,
                proof: (),
            },
            stamp: membership.stamp,
        },
    })
}

fn decode_change(change: WireChange) -> Result<Change, Error> {
    let stamps = Stamps::read(&change.nodes, &change.stamps)?;
    Ok(Change {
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

fn encode_message(message: &Message) -> Result<WireMessage, Error> {
    Ok(match message {
        Message::Hello {
            version,
            group_id,
            counter,
            received,
        } => WireMessage::Hello {
            version: *version,
            group: decode_hexadecimal(group_id, "group id")?,
            counter: check_counter(*counter)?,
            received: check_counter(*received)?,
        },
        Message::Rows { change, up_to } => WireMessage::Rows {
            change: encode_change(change)?,
            up_to: check_counter(*up_to)?,
        },
        Message::Have { received } => WireMessage::Have {
            received: check_counter(*received)?,
        },
        Message::Refused { reason } => WireMessage::Refused { reason: *reason },
    })
}

fn decode_message(message: WireMessage) -> Result<Message, Error> {
    Ok(match message {
        WireMessage::Hello {
            version,
            group,
            counter,
            received,
        } => Message::Hello {
            version,
            group_id: encode_hexadecimal(&group),
            counter: check_counter(counter)?,
            received: check_counter(received)?,
        },
        WireMessage::Rows { change, up_to } => Message::Rows {
            change: decode_change(change)?,
            up_to: check_counter(up_to)?,
        },
        WireMessage::Have { received } => Message::Have {
            received: check_counter(received)?,
        },
        WireMessage::Refused { reason } => Message::Refused { reason },
    })
}

/// Refuses a `Hello` or a `Rows` from a newer app by the version that comes first, before reading
/// a layout this app may not know.
fn check_version(bytes: &[u8]) -> Result<(), Error> {
    let (tag, rest) = postcard::take_from_bytes::<u32>(bytes)?;
    let ours = match tag {
        HELLO => PROTOCOL_VERSION,
        ROWS => FORMAT_VERSION,
        _ => return Ok(()),
    };
    let (version, _) = postcard::take_from_bytes::<u32>(rest)?;
    if version > ours {
        return Err(Error::NewerVersion);
    }

    Ok(())
}

/// A message's bytes.
pub(crate) fn encode(message: &Message) -> Result<Vec<u8>, Error> {
    Ok(postcard::to_allocvec(&encode_message(message)?)?)
}

/// A message read from its bytes, all of them.
pub(crate) fn decode(bytes: &[u8]) -> Result<Message, Error> {
    check_version(bytes)?;
    let (message, rest) = postcard::take_from_bytes::<WireMessage>(bytes)?;
    if !rest.is_empty() {
        return Err(Error::TrailingBytes);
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
                "have, at the highest counter JavaScript holds exactly",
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
    fn encode_altered_rows(alter: impl FnOnce(&mut WireChange)) -> Vec<u8> {
        let full = build_full_change();
        let message: Message =
            serde_json::from_value(json!({ "type": "rows", "change": full, "upTo": 1 })).unwrap();
        let WireMessage::Rows { mut change, up_to } = encode_message(&message).unwrap() else {
            unreachable!("a Rows message encodes as one");
        };
        alter(&mut change);
        postcard::to_allocvec(&WireMessage::Rows { change, up_to }).unwrap()
    }

    fn build_invalid_bytes() -> Vec<(&'static str, Vec<u8>, &'static str)> {
        let messages = build_valid_messages();
        let find =
            |name: &str| encode_value(&messages.iter().find(|(each, _)| *each == name).unwrap().1);
        let mut trailing = find("have");
        trailing.push(0);
        let mut truncated = find("rows with every kind of row, sharing stamps");
        truncated.pop();
        let write = |message: &WireMessage| postcard::to_allocvec(message).unwrap();
        let past_javascript = write(&WireMessage::Have {
            received: MAX_COUNTER + 1,
        });
        let hello = |counter, received| WireMessage::Hello {
            version: 1,
            group: [0; 16],
            counter,
            received,
        };
        let empty_change = || WireChange {
            version: 1,
            nodes: Vec::new(),
            stamps: Vec::new(),
            activities: Vec::new(),
            blocks: Vec::new(),
            settings: None,
            devices: Vec::new(),
        };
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
            ("a byte after the message", trailing, "trailing-bytes"),
            ("a message cut short", truncated, "unreadable"),
            (
                "a message this protocol doesn't have",
                vec![9],
                "unreadable",
            ),
            (
                "a counter past JavaScript's exact numbers",
                past_javascript,
                "counter",
            ),
            (
                "a hello with a counter past JavaScript's exact numbers",
                write(&hello(MAX_COUNTER + 1, 0)),
                "counter",
            ),
            (
                "a hello having received past JavaScript's exact numbers",
                write(&hello(0, MAX_COUNTER + 1)),
                "counter",
            ),
            (
                "rows up to a counter past JavaScript's exact numbers",
                write(&WireMessage::Rows {
                    change: empty_change(),
                    up_to: MAX_COUNTER + 1,
                }),
                "counter",
            ),
            (
                "a node id no app writes, which no stamp uses",
                encode_altered_rows(|change| change.nodes.push("not valid!".to_owned())),
                "stamp",
            ),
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
                    change.devices[0].membership.value.proof = Some(vec![1, 2, 3]);
                }),
                "proof",
            ),
        ]
    }

    fn build_vectors() -> Value {
        let valid: Vec<Value> = build_valid_messages()
            .into_iter()
            .map(|(name, message)| {
                let bytes = encode_hexadecimal(&encode_value(&message));
                json!({ "name": name, "message": message, "bytes": bytes })
            })
            .collect();
        let invalid: Vec<Value> = build_invalid_bytes()
            .into_iter()
            .map(|(name, bytes, problem)| {
                json!({ "name": name, "bytes": encode_hexadecimal(&bytes), "problem": problem })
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

    fn name_problem(error: &Error) -> &'static str {
        match error {
            Error::NotAMessage(_) => "not-a-message",
            Error::Unreadable(_) => "unreadable",
            Error::NewerVersion => "newer-version",
            Error::TrailingBytes => "trailing-bytes",
            Error::Stamp(_) => "stamp",
            Error::StampReference => "stamp-reference",
            Error::Hexadecimal(_) => "hexadecimal",
            Error::Proof => "proof",
            Error::Counter => "counter",
            Error::TooLarge => "too-large",
            Error::Write(_) => "write",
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
        let hello = WireMessage::Hello {
            version: 1,
            group: [0; 16],
            counter: 0,
            received: 0,
        };
        let have = WireMessage::Have { received: 300 };
        assert_eq!(postcard::to_allocvec(&hello).unwrap()[0], 0);
        assert_eq!(postcard::to_allocvec(&have).unwrap(), [2, 0xac, 0x02]);
    }

    #[test]
    fn writes_a_stamp_once_however_often_it_is_used() {
        let mut table = Table::default();
        let first = table.refer(PHONE).unwrap();
        let again = table.refer(PHONE).unwrap();
        let other = table.refer(LAPTOP).unwrap();
        assert_eq!((first, again, other), (0, 0, 1));
        assert_eq!(table.nodes, ["phone", "laptop"]);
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

    #[test]
    fn reads_and_writes_hexadecimal_keys() {
        let key = "00ff10ab".repeat(4);
        let bytes: [u8; 16] = decode_hexadecimal(&key, "group id").unwrap();
        assert_eq!(encode_hexadecimal(&bytes), key);
        assert!(decode_hexadecimal::<16>(&key.to_uppercase(), "group id").is_err());
        assert!(decode_hexadecimal::<16>(&key[1..], "group id").is_err());
        assert!(decode_hexadecimal::<16>(&"g".repeat(32), "group id").is_err());
    }
}
