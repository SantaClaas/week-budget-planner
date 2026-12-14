//! An Ed25519 public key (RFC 8032), as the record keeps it.
//!
//! The checks on its bytes stay here rather than in a library, so that every provider refuses the
//! same keys: ed25519-dalek alone reads an encoding of y above the field prime, and graviola's check
//! isn't strict about points of small order.

use super::{Unreadable, take};

/// The field prime of Curve25519, 2^255 - 19, little-endian, as Ed25519 writes y.
const PRIME: [u8; 32] = [
    0xed, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f,
];
/// The encodings of Ed25519's eight points of small order, with the "negative zero" twins of the
/// two whose x is zero (libsodium's list). A key or a signature's R among them proves nothing: a
/// small-order key with R the identity and S zero "signs" every message under a check that isn't
/// strict. Every provider refuses them, so all of them agree on which answers hold.
pub(crate) const SMALL_ORDER: [[u8; 32]; 10] = [
    // The identity, order 1, and its twin.
    [
        0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0,
    ],
    [
        0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0x80,
    ],
    // Order 2, y = p - 1, and its twin.
    [
        0xec, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
        0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
        0xff, 0x7f,
    ],
    [
        0xec, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
        0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
        0xff, 0xff,
    ],
    // Order 4, y = 0.
    [0; 32],
    [
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0x80,
    ],
    // Order 8.
    [
        0xc7, 0x17, 0x6a, 0x70, 0x3d, 0x4d, 0xd8, 0x4f, 0xba, 0x3c, 0x0b, 0x76, 0x0d, 0x10, 0x67,
        0x0f, 0x2a, 0x20, 0x53, 0xfa, 0x2c, 0x39, 0xcc, 0xc6, 0x4e, 0xc7, 0xfd, 0x77, 0x92, 0xac,
        0x03, 0x7a,
    ],
    [
        0xc7, 0x17, 0x6a, 0x70, 0x3d, 0x4d, 0xd8, 0x4f, 0xba, 0x3c, 0x0b, 0x76, 0x0d, 0x10, 0x67,
        0x0f, 0x2a, 0x20, 0x53, 0xfa, 0x2c, 0x39, 0xcc, 0xc6, 0x4e, 0xc7, 0xfd, 0x77, 0x92, 0xac,
        0x03, 0xfa,
    ],
    [
        0x26, 0xe8, 0x95, 0x8f, 0xc2, 0xb2, 0x27, 0xb0, 0x45, 0xc3, 0xf4, 0x89, 0xf2, 0xef, 0x98,
        0xf0, 0xd5, 0xdf, 0xac, 0x05, 0xd3, 0xc6, 0x33, 0x39, 0xb1, 0x38, 0x02, 0x88, 0x6d, 0x53,
        0xfc, 0x05,
    ],
    [
        0x26, 0xe8, 0x95, 0x8f, 0xc2, 0xb2, 0x27, 0xb0, 0x45, 0xc3, 0xf4, 0x89, 0xf2, 0xef, 0x98,
        0xf0, 0xd5, 0xdf, 0xac, 0x05, 0xd3, 0xc6, 0x33, 0x39, 0xb1, 0x38, 0x02, 0x88, 0x6d, 0x53,
        0xfc, 0x85,
    ],
];

/// Whether 32 bytes encode y below the field prime, as RFC 8032 5.1.3 asks: the top bit is x's
/// sign, so it's left out. Compared from the most significant byte down.
fn is_canonical(encoded: &[u8; 32]) -> bool {
    let mut without_sign = *encoded;
    without_sign[31] &= 0x7f;
    without_sign.iter().rev().lt(PRIME.iter().rev())
}

/// An Ed25519 public key's 32 bytes: a compressed point. Only made from a canonical encoding that
/// isn't one of small order; whether it's on the curve is the provider's to check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Point([u8; 32]);

impl Point {
    /// Reads the key from the `subjectPublicKey` of its `SubjectPublicKeyInfo`.
    pub(super) fn read(bytes: &[u8]) -> Result<Self, Unreadable> {
        let key = take::<32>(bytes)?;
        if !is_canonical(&key) {
            return Err(Unreadable::NotCanonical);
        }

        if SMALL_ORDER.contains(&key) {
            return Err(Unreadable::SmallOrder);
        }

        Ok(Self(key))
    }

    /// The key's 32 bytes.
    #[must_use]
    pub const fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn refuses_a_key_of_small_order() {
        for point in SMALL_ORDER {
            assert_eq!(
                Point::read(&point),
                Err(Unreadable::SmallOrder),
                "{point:02x?}"
            );
        }
    }

    #[test]
    fn lists_only_points_of_small_order() {
        // ed25519-dalek, independent of the list, says each is weak or no point at all.
        for point in SMALL_ORDER {
            let decompressed = ed25519_dalek::VerifyingKey::from_bytes(&point);
            assert!(
                decompressed.is_err() || decompressed.is_ok_and(|key| key.is_weak()),
                "{point:02x?}"
            );
        }
    }

    #[test]
    fn refuses_a_key_that_is_not_canonical() {
        // y = p + 2 decompresses in ed25519-dalek to the point y = 2 would, if it were one.
        let mut above = PRIME;
        above[0] += 2;
        assert!(!is_canonical(&above));
        assert!(!is_canonical(&PRIME));
        assert_eq!(Point::read(&above), Err(Unreadable::NotCanonical));
        let mut below = PRIME;
        below[0] -= 1;
        assert!(is_canonical(&below));
        // The sign bit isn't part of y.
        below[31] |= 0x80;
        assert!(is_canonical(&below));
    }

    #[test]
    fn refuses_another_length() {
        assert_eq!(
            Point::read(&[7; 31]),
            Err(Unreadable::OtherLength {
                found: 31,
                expected: 32
            })
        );
    }
}
