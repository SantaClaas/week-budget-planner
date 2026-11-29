//! The sync protocol's codec, for the app: a message as the JSON text src/sync/message.ts reads
//! and writes, to and from its bytes on a stream (see crates/protocol). It lives in this module
//! because the codec is Rust and this is the app's one WebAssembly module; it needs no node.

use wasm_bindgen::prelude::wasm_bindgen;

use crate::failure::Failure;

/// A message's bytes, from its JSON.
///
/// # Errors
///
/// [`crate::Type::Invalid`] for JSON that isn't a message the app writes.
#[wasm_bindgen(js_name = encodeMessage)]
pub fn encode_message(message: &str) -> Result<Vec<u8>, Failure> {
    Ok(week_budget_planner_protocol::encode(message)?)
}

/// A message's JSON, from all of its bytes. The app still checks it strictly.
///
/// # Errors
///
/// [`crate::Type::NewerVersion`] for a message from a newer version of the app, and
/// [`crate::Type::Invalid`] for bytes that aren't a message.
#[wasm_bindgen(js_name = decodeMessage)]
pub fn decode_message(bytes: &[u8]) -> Result<String, Failure> {
    Ok(week_budget_planner_protocol::decode(bytes)?)
}

#[cfg(test)]
mod test {
    use super::*;
    use crate::Type;

    #[test]
    fn encodes_and_decodes_a_message() {
        let message = r#"{"type":"have","received":300}"#;
        let bytes = encode_message(message).unwrap();
        assert_eq!(bytes, [2, 0xac, 0x02]);
        assert_eq!(decode_message(&bytes).unwrap(), message);
    }

    #[test]
    fn names_a_message_from_a_newer_app_apart_from_an_invalid_one() {
        assert_eq!(
            decode_message(&[0, 2]).unwrap_err().r#type(),
            Type::NewerVersion
        );
        assert_eq!(decode_message(&[9]).unwrap_err().r#type(), Type::Invalid);
        assert_eq!(encode_message("{}").unwrap_err().r#type(), Type::Invalid);
    }
}
