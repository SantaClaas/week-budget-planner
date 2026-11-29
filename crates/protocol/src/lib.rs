//! The sync protocol's messages and their wire format, shared by every side that speaks it: the
//! browser's transport module today, and the server and a native app later (see The envelope in
//! docs/spec/sync.md and The messages in docs/spec/self-service.md).
//!
//! The app hands a message over as JSON text, in the shape src/sync/message.ts parses, and gets one
//! back the same way. The codec reads and writes the layout; the app checks every value strictly
//! after decoding, as it does every change it receives.

mod message;
mod stamp;
mod wire;

use thiserror::Error;

pub use stamp::Invalid as InvalidStamp;

/// Why a message couldn't be encoded or decoded.
#[derive(Debug, Error)]
pub enum Error {
    /// The JSON wasn't a message in the shape the app writes.
    #[error("not a message as the app writes it: {0}")]
    NotAMessage(#[from] serde_json::Error),
    /// The bytes didn't hold a message in this layout.
    #[error("bytes that aren't a message: {0}")]
    Unreadable(#[from] postcard::Error),
    /// A newer version of the app sent it: a `Hello` of a newer protocol, or a `Rows` with a change
    /// of a newer format.
    #[error("a newer version of the app sent it")]
    NewerVersion,
    /// More bytes followed the message.
    #[error("bytes after the message")]
    TrailingBytes,
    #[error(transparent)]
    Stamp(#[from] InvalidStamp),
    /// A register referred to a stamp, or a stamp to a node id, that the change's table doesn't have.
    #[error("a stamp or node id the change's table doesn't have")]
    StampReference,
    /// A key or a group's id wasn't lowercase hexadecimal of its length.
    #[error("not the lowercase hexadecimal of a {0}")]
    Hexadecimal(&'static str),
    /// A membership carried a proof, which nothing can check yet.
    #[error("a membership proof, which nothing can check yet")]
    Proof,
    /// A counter was past what JavaScript holds exactly.
    #[error("a counter past what JavaScript holds exactly")]
    Counter,
    /// A change used more stamps or node ids than a table can number.
    #[error("more stamps or node ids than a table can number")]
    TooLarge,
    /// The decoded message couldn't be written as JSON, which only a bug could cause.
    #[error("the decoded message didn't write as JSON: {0}")]
    Write(serde_json::Error),
}

/// A message's bytes, from the JSON the app writes.
///
/// # Errors
///
/// [`Error::NotAMessage`] for JSON that isn't a message, [`Error::Stamp`] for a stamp the app
/// couldn't have written, [`Error::Hex`] for a key or group id that isn't lowercase hexadecimal,
/// [`Error::Counter`] for a counter past JavaScript's exact numbers, and [`Error::TooLarge`] for a
/// table too long to number.
pub fn encode(message: &str) -> Result<Vec<u8>, Error> {
    let message: message::Message = serde_json::from_str(message)?;
    wire::encode(&message)
}

/// A message's JSON, from all of its bytes.
///
/// # Errors
///
/// [`Error::NewerVersion`] for a message from a newer app, [`Error::Unreadable`] for bytes that
/// aren't a message, [`Error::TrailingBytes`] for bytes after it, and [`Error::Stamp`],
/// [`Error::StampReference`], [`Error::Proof`] or [`Error::Counter`] for a message no app writes.
pub fn decode(bytes: &[u8]) -> Result<String, Error> {
    let message = wire::decode(bytes)?;
    serde_json::to_string(&message).map_err(Error::Write)
}
