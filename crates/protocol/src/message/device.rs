//! A device's row in the group's device list: its key and its registers, each value checked as the
//! app checks it (see `parseDevice` in src/merge/row.ts and src/device/index.ts).

use serde::{Deserialize, Serialize};

use super::name::Name;
use super::{Bytes, Refused, Register};

/// A device's key: the 32 bytes of its node's public key. In JSON it's 64 lowercase hexadecimal
/// digits, as iroh writes a node id; on the wire, the bytes.
pub(crate) type DeviceKey = Bytes<32>;

/// The most characters a relay's URL can have.
const MAX_RELAY_CHARACTERS: usize = 200;

/// The relay a device is reached through: an http or https URL of at most 200 characters, written
/// as the WHATWG URL Standard writes it, so it compares as text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub(crate) struct Relay(Box<str>);

impl TryFrom<String> for Relay {
    type Error = Refused;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        let refused = Refused("an http or https URL of at most 200 characters, as URL writes it");
        // A URL as the standard writes it is ASCII, so its bytes are JavaScript's characters.
        if text.len() > MAX_RELAY_CHARACTERS {
            return Err(refused);
        }

        let url = url::Url::parse(&text).map_err(|_| refused)?;
        let is_relay = matches!(url.scheme(), "http" | "https") && url.as_str() == text;
        if !is_relay {
            return Err(refused);
        }

        Ok(Self(text.into()))
    }
}

impl From<Relay> for String {
    fn from(relay: Relay) -> Self {
        relay.0.into()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Identity {
    pub(crate) relay: Relay,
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
    pub(crate) id: DeviceKey,
    pub(crate) identity: Register<Identity>,
    pub(crate) name: Register<Name>,
    pub(crate) membership: Register<Membership>,
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn keeps_a_relay_as_url_writes_it() {
        for relay in [
            "https://relay.example/",
            "http://localhost:8080/relay",
            "https://relay.example/?a=1",
            &format!("https://relay.example/{}", "x".repeat(178)),
        ] {
            assert!(Relay::try_from(relay.to_owned()).is_ok(), "{relay}");
        }

        for relay in [
            "https://relay.example",
            "HTTPS://relay.example/",
            "wss://relay.example/",
            "relay.example",
            "",
            &format!("https://relay.example/{}", "x".repeat(179)),
        ] {
            assert!(Relay::try_from(relay.to_owned()).is_err(), "{relay}");
        }
    }
}
