//! The sync protocol's messages and their wire format, shared by every side that speaks it: the
//! browser's transport module today, and the server and a native app later (see The envelope in
//! docs/spec/sync.md and The messages in docs/spec/self-service.md).
//!
//! The app hands a message over as JSON text, in the shape src/sync/message.ts parses, and gets one
//! back the same way. Every value is checked by its type as it's read, from either side, and the app
//! still checks what it gets, as it does every change it receives.

mod hexadecimal;
mod message;
mod stamp;
mod wire;

use thiserror::Error;

pub use stamp::Invalid as InvalidStamp;

/// Why a message couldn't be encoded.
#[derive(Debug, Error)]
pub enum EncodeError {
    /// The JSON wasn't a message the app writes: not its shape, or a value that breaks its rule,
    /// such as a day 7 or a stamp out of range. The error says which.
    #[error("not a message as the app writes it: {0}")]
    NotAMessage(#[from] serde_json::Error),
    /// A change used more stamps or node ids than a table can number.
    #[error("more stamps or node ids than a table can number")]
    TooLarge,
    /// The message couldn't be written as bytes, which only a bug could cause.
    #[error("the message didn't write as bytes: {0}")]
    Write(postcard::Error),
}

/// Why bytes couldn't be decoded into a message.
#[derive(Debug, Error)]
pub enum DecodeError {
    /// A newer version of the app sent it: a `Hello` of a newer protocol, or a `Rows` with a change
    /// of a newer format.
    #[error("a newer version of the app sent it")]
    NewerVersion,
    /// The bytes didn't hold a message in this layout, or held a value that breaks its rule.
    #[error("bytes that aren't a message: {0}")]
    Unreadable(#[from] postcard::Error),
    /// More bytes followed the message.
    #[error("bytes after the message")]
    TrailingBytes,
    /// A stamp in the change's table was out of range.
    #[error(transparent)]
    Stamp(#[from] InvalidStamp),
    /// A register referred to a stamp, or a stamp to a node id, that the change's table doesn't have.
    #[error("a stamp or node id the change's table doesn't have")]
    StampReference,
    /// A membership carried a proof, which nothing can check yet.
    #[error("a membership proof, which nothing can check yet")]
    Proof,
    /// The decoded message couldn't be written as JSON, which only a bug could cause.
    #[error("the decoded message didn't write as JSON: {0}")]
    Write(serde_json::Error),
}

/// A message's bytes, from the JSON the app writes.
///
/// # Errors
///
/// [`EncodeError::NotAMessage`] for JSON that isn't a message the app writes, and
/// [`EncodeError::TooLarge`] for a table too long to number.
pub fn encode(message: &str) -> Result<Vec<u8>, EncodeError> {
    let message: message::Message = serde_json::from_str(message)?;
    wire::encode(&message)
}

/// A message's JSON, from all of its bytes.
///
/// # Errors
///
/// [`DecodeError::NewerVersion`] for a message from a newer app, [`DecodeError::Unreadable`] for
/// bytes that aren't a message, [`DecodeError::TrailingBytes`] for bytes after it, and
/// [`DecodeError::Stamp`], [`DecodeError::StampReference`] or [`DecodeError::Proof`] for a change
/// no app writes.
pub fn decode(bytes: &[u8]) -> Result<String, DecodeError> {
    let message = wire::decode(bytes)?;
    serde_json::to_string(&message).map_err(DecodeError::Write)
}
