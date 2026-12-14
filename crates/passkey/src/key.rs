//! The passkey's public key as the record keeps it: the raw key of its algorithm, as an array.
//!
//! It's parsed once from the `SubjectPublicKeyInfo` the browser's `getPublicKey()` gives at
//! registration. Nothing else reads DER, so a provider only gets bytes of the right length, and
//! only has to check that they make a key of its curve.

use thiserror::Error;

/// The `SubjectPublicKeyInfo` header of an uncompressed P-256 point (RFC 5480): the point follows.
const P256_HEADER: [u8; 26] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
    0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];
/// The `SubjectPublicKeyInfo` header of an Ed25519 key (RFC 8410): the key follows.
const ED25519_HEADER: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];

/// The tag SEC 1 puts before an uncompressed point's x and y.
const UNCOMPRESSED: u8 = 0x04;
/// The field prime of Curve25519, 2^255 - 19, little-endian, as Ed25519 writes y.
const ED25519_PRIME: [u8; 32] = [
    0xed, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f,
];
/// The encodings of Ed25519's eight points of small order, with the "negative zero" twins of the
/// two whose x is zero (libsodium's list). A key or a signature's R among them proves nothing: a
/// small-order key with R the identity and S zero "signs" every message under a check that isn't
/// strict. Every provider refuses them, so all of them agree on which answers hold.
pub(crate) const ED25519_SMALL_ORDER: [[u8; 32]; 10] = [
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
    without_sign.iter().rev().lt(ED25519_PRIME.iter().rev())
}

/// The signature algorithms the check takes, by their COSE numbers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Algorithm {
    /// ECDSA on P-256 with SHA-256, COSE -7, with the signature in DER as WebAuthn sends it.
    /// Nearly every passkey uses it.
    Es256,
    /// `EdDSA` with Ed25519, COSE -8, with the 64 bytes of RFC 8032, checked strictly.
    EdDsa,
}

impl Algorithm {
    /// The algorithm for a COSE number, if the check takes it.
    pub(crate) const fn read(cose: i64) -> Option<Self> {
        match cose {
            -7 => Some(Self::Es256),
            -8 => Some(Self::EdDsa),
            _ => None,
        }
    }
}

/// An uncompressed P-256 point, as SEC 1 and X9.62 write it: `0x04`, then x and y. Only made with
/// that tag; whether it's on the curve is the provider's to check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct P256Point([u8; 65]);

impl P256Point {
    /// The point's 65 bytes.
    #[must_use]
    pub const fn as_bytes(&self) -> &[u8; 65] {
        &self.0
    }
}

/// An Ed25519 public key's 32 bytes (RFC 8032): a compressed point. Only made from a canonical
/// encoding that isn't one of small order; whether it's on the curve is the provider's to check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ed25519Point([u8; 32]);

impl Ed25519Point {
    /// The key's 32 bytes.
    #[must_use]
    pub const fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }
}

/// Why the browser's `SubjectPublicKeyInfo` isn't a key of the algorithm it reported.
#[derive(Debug, Error, Clone, Copy, PartialEq, Eq)]
pub enum Unreadable {
    /// It doesn't start with the algorithm's `SubjectPublicKeyInfo` header.
    #[error("the key doesn't start with its algorithm's SubjectPublicKeyInfo header")]
    OtherHeader,
    /// The key after the header isn't the algorithm's length.
    #[error("the key is {found} bytes, not {expected}")]
    OtherLength {
        /// The key's length after the header.
        found: usize,
        /// The algorithm's.
        expected: usize,
    },
    /// The P-256 point doesn't start with the tag of an uncompressed point.
    #[error("the P-256 point isn't uncompressed")]
    Compressed,
    /// The Ed25519 key's y isn't below the field prime.
    #[error("the Ed25519 key isn't encoded canonically")]
    NotCanonical,
    /// The Ed25519 key is one of the points of small order.
    #[error("the Ed25519 key is a point of small order")]
    SmallOrder,
}

/// The fixed-length key after an algorithm's header.
fn strip_header<const LENGTH: usize>(
    public_key: &[u8],
    header: &[u8],
) -> Result<[u8; LENGTH], Unreadable> {
    let key = public_key
        .strip_prefix(header)
        .ok_or(Unreadable::OtherHeader)?;
    <[u8; LENGTH]>::try_from(key).map_err(|_| Unreadable::OtherLength {
        found: key.len(),
        expected: LENGTH,
    })
}

/// A public key of one of the algorithms the check takes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Public {
    Es256(P256Point),
    EdDsa(Ed25519Point),
}

impl Public {
    /// Reads the key the browser gave as `SubjectPublicKeyInfo`, for the algorithm it reported.
    ///
    /// # Errors
    ///
    /// [`Unreadable`] when it isn't that algorithm's header followed by a key of its length, a
    /// P-256 point without its tag, or an Ed25519 key that isn't canonical or is of small order.
    pub(crate) fn read(algorithm: Algorithm, public_key: &[u8]) -> Result<Self, Unreadable> {
        match algorithm {
            Algorithm::Es256 => {
                let point = strip_header::<65>(public_key, &P256_HEADER)?;
                if point[0] != UNCOMPRESSED {
                    return Err(Unreadable::Compressed);
                }

                Ok(Self::Es256(P256Point(point)))
            }
            Algorithm::EdDsa => {
                let key = strip_header::<32>(public_key, &ED25519_HEADER)?;
                if !is_canonical(&key) {
                    return Err(Unreadable::NotCanonical);
                }

                if ED25519_SMALL_ORDER.contains(&key) {
                    return Err(Unreadable::SmallOrder);
                }

                Ok(Self::EdDsa(Ed25519Point(key)))
            }
        }
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn reads_a_key_of_its_algorithm_and_length() {
        let ed25519 = [ED25519_HEADER.as_slice(), &[7; 32]].concat();
        assert_eq!(
            Public::read(Algorithm::EdDsa, &ed25519),
            Ok(Public::EdDsa(Ed25519Point([7; 32])))
        );
        let p256 = [P256_HEADER.as_slice(), &[4; 65]].concat();
        assert_eq!(
            Public::read(Algorithm::Es256, &p256),
            Ok(Public::Es256(P256Point([4; 65])))
        );
    }

    #[test]
    fn refuses_another_header_or_length() {
        let short = [ED25519_HEADER.as_slice(), &[7; 31]].concat();
        let long = [ED25519_HEADER.as_slice(), &[7; 33]].concat();
        let other = [P256_HEADER.as_slice(), &[4; 65]].concat();
        assert_eq!(
            Public::read(Algorithm::EdDsa, &short),
            Err(Unreadable::OtherLength {
                found: 31,
                expected: 32
            })
        );
        assert_eq!(
            Public::read(Algorithm::EdDsa, &long),
            Err(Unreadable::OtherLength {
                found: 33,
                expected: 32
            })
        );
        assert_eq!(
            Public::read(Algorithm::EdDsa, &other),
            Err(Unreadable::OtherHeader)
        );
        assert_eq!(
            Public::read(Algorithm::Es256, &[4; 65]),
            Err(Unreadable::OtherHeader)
        );
    }

    #[test]
    fn refuses_a_p256_point_without_its_tag() {
        let compressed = [P256_HEADER.as_slice(), &[2], &[4; 64]].concat();
        assert_eq!(
            Public::read(Algorithm::Es256, &compressed),
            Err(Unreadable::Compressed)
        );
    }

    #[test]
    fn refuses_an_ed25519_key_of_small_order() {
        for point in ED25519_SMALL_ORDER {
            let der = [ED25519_HEADER.as_slice(), &point].concat();
            assert_eq!(
                Public::read(Algorithm::EdDsa, &der),
                Err(Unreadable::SmallOrder),
                "{point:02x?}"
            );
        }
    }

    #[test]
    fn lists_only_points_of_small_order() {
        // ed25519-dalek, independent of the list, says each is weak or no point at all.
        for point in ED25519_SMALL_ORDER {
            let decompressed = ed25519_dalek::VerifyingKey::from_bytes(&point);
            assert!(
                decompressed.is_err() || decompressed.is_ok_and(|key| key.is_weak()),
                "{point:02x?}"
            );
        }
    }

    #[test]
    fn refuses_an_ed25519_key_that_is_not_canonical() {
        // y = p + 2 decompresses in ed25519-dalek to the point y = 2 would, if it were one.
        let mut above = ED25519_PRIME;
        above[0] += 2;
        assert!(!is_canonical(&above));
        assert!(!is_canonical(&ED25519_PRIME));
        let der = [ED25519_HEADER.as_slice(), &above].concat();
        assert_eq!(
            Public::read(Algorithm::EdDsa, &der),
            Err(Unreadable::NotCanonical)
        );
        let mut below = ED25519_PRIME;
        below[0] -= 1;
        assert!(is_canonical(&below));
        // The sign bit isn't part of y.
        below[31] |= 0x80;
        assert!(is_canonical(&below));
    }
}
