//! Frames: how one message's bytes travel on a stream that carries many, each after its length.
//! A stream is only bytes in order, with nothing to say where one message ends and the next begins,
//! so each goes as its length, 4 bytes big-endian, and then the bytes themselves.
//!
//! Our own rather than tokio-util's `LengthDelimitedCodec`: that works on tokio's `AsyncRead`,
//! which iroh's stream in the browser would need an adapter for, and a frame half received when a
//! deadline passes has to stay for the next read, which the stream's own buffer does.

use thiserror::Error;

/// How many bytes a frame's length takes.
const HEADER_LENGTH: usize = 4;

/// Why bytes can't be sent as one frame: a length of 4 bytes can't say how many there are.
#[derive(Debug, Error)]
#[error("{length} bytes, more than a frame's length of 4 bytes can say")]
pub(crate) struct Unsayable {
    length: usize,
}

/// Why the bytes on a stream aren't a frame the reader takes.
#[derive(Debug, Error)]
#[error("a frame of {length} bytes, more than the {limit} the reader takes")]
pub(crate) struct TooLong {
    length: usize,
    limit: usize,
}

/// A frame of the bytes: their length, then the bytes.
///
/// # Errors
///
/// [`Unsayable`] for more bytes than a length of 4 bytes can say.
pub(crate) fn encode(bytes: &[u8]) -> Result<Vec<u8>, Unsayable> {
    let length = u32::try_from(bytes.len()).map_err(|_| Unsayable {
        length: bytes.len(),
    })?;
    let mut frame = Vec::with_capacity(HEADER_LENGTH + bytes.len());
    frame.extend_from_slice(&length.to_be_bytes());
    frame.extend_from_slice(bytes);
    Ok(frame)
}

/// Takes the first whole frame's bytes out of what was received so far, leaving the rest, or none
/// while the frame hasn't all arrived.
///
/// * `received` - What arrived on the stream and wasn't taken yet.
/// * `limit` - The most bytes a frame may hold.
///
/// # Errors
///
/// [`TooLong`] for a frame that says it holds more than `limit` bytes, which is refused as soon as
/// its length has arrived, before its bytes are waited for.
pub(crate) fn take(received: &mut Vec<u8>, limit: usize) -> Result<Option<Vec<u8>>, TooLong> {
    let Some(header) = received.first_chunk::<HEADER_LENGTH>() else {
        return Ok(None);
    };

    // A length of 4 bytes fits a usize on the 32- and 64-bit targets the transport builds for.
    // Where a usize were narrower, a length that doesn't fit is more than any buffer there could
    // hold, so it's taken as the most there is, and refused below as longer than the limit.
    let length = usize::try_from(u32::from_be_bytes(*header)).unwrap_or(usize::MAX);
    if length > limit {
        return Err(TooLong { length, limit });
    }

    let end = HEADER_LENGTH + length;
    if received.len() < end {
        return Ok(None);
    }

    let frame = received[HEADER_LENGTH..end].to_vec();
    received.drain(..end);
    Ok(Some(frame))
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn writes_the_length_before_the_bytes() {
        assert_eq!(encode(&[7, 8]).unwrap(), [0, 0, 0, 2, 7, 8]);
        assert_eq!(encode(&[]).unwrap(), [0, 0, 0, 0]);
    }

    #[test]
    fn takes_a_frame_once_it_has_all_arrived() {
        let mut received = vec![0, 0];
        assert_eq!(take(&mut received, 10).unwrap(), None);
        received.extend([0, 3, 1, 2]);
        assert_eq!(take(&mut received, 10).unwrap(), None);
        received.extend([3, 0, 0, 0, 0, 0]);
        assert_eq!(take(&mut received, 10).unwrap(), Some(vec![1, 2, 3]));
        assert_eq!(take(&mut received, 10).unwrap(), Some(vec![]));
        assert_eq!(received, [0]);
    }

    #[test]
    fn refuses_a_frame_longer_than_the_limit_before_it_arrives() {
        let mut received = encode(&[0; 11]).unwrap();
        received.truncate(4);
        assert!(take(&mut received, 10).is_err());
        let mut at_the_limit = encode(&[0; 10]).unwrap();
        assert_eq!(take(&mut at_the_limit, 10).unwrap(), Some(vec![0; 10]));
    }
}
