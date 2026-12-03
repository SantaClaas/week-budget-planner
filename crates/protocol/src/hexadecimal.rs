//! Bytes as lowercase hexadecimal text, as the app writes a device's key and a group's id.

/// The hexadecimal digits, by their value.
const DIGITS: &[u8; 16] = b"0123456789abcdef";

/// The bytes' text: two lowercase digits per byte.
pub(crate) fn encode(bytes: &[u8]) -> String {
    let mut text = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        text.push(char::from(DIGITS[usize::from(byte >> 4)]));
        text.push(char::from(DIGITS[usize::from(byte & 0x0f)]));
    }

    text
}

/// The value of a lowercase hexadecimal digit, or `None` for any other character.
fn read_digit(digit: u8) -> Option<u8> {
    let place = DIGITS.iter().position(|each| *each == digit)?;
    u8::try_from(place).ok()
}

/// The bytes of exactly `LENGTH` bytes' text, or `None` for text of another length, in capitals or
/// with a character that isn't a digit.
pub(crate) fn decode<const LENGTH: usize>(text: &str) -> Option<[u8; LENGTH]> {
    let (pairs, rest) = text.as_bytes().as_chunks::<2>();
    if pairs.len() != LENGTH || !rest.is_empty() {
        return None;
    }

    let mut bytes = [0; LENGTH];
    for (byte, [high, low]) in bytes.iter_mut().zip(pairs) {
        *byte = (read_digit(*high)? << 4) | read_digit(*low)?;
    }

    Some(bytes)
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn reads_and_writes_lowercase_hexadecimal() {
        let text = "00ff10ab".repeat(4);
        let bytes: [u8; 16] = decode(&text).unwrap();
        assert_eq!(encode(&bytes), text);
        assert_eq!(decode::<16>(&text.to_uppercase()), None);
        assert_eq!(decode::<16>(text.get(1..).unwrap()), None);
        assert_eq!(decode::<15>(&text), None);
        assert_eq!(decode::<16>(&"g".repeat(32)), None);
    }
}
