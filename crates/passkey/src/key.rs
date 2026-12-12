//! The passkey's public key as the record keeps it: the raw key of its algorithm, as an array.
//!
//! It's parsed once from the `SubjectPublicKeyInfo` the browser's `getPublicKey()` gives at
//! registration. Nothing else reads DER, so a provider only gets bytes of the right length, and
//! only has to check that they make a key of its curve.

/// The `SubjectPublicKeyInfo` header of an uncompressed P-256 point (RFC 5480): the point follows.
const P256_HEADER: [u8; 26] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
    0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];
/// The `SubjectPublicKeyInfo` header of an Ed25519 key (RFC 8410): the key follows.
const ED25519_HEADER: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];

/// The signature algorithms the check takes, by their COSE numbers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Algorithm {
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

/// An uncompressed P-256 point, as SEC 1 and X9.62 write it: `0x04`, then x and y. Whether it's on
/// the curve is the provider's to check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct P256Point([u8; 65]);

impl P256Point {
    /// The point's 65 bytes.
    #[must_use]
    pub const fn as_bytes(&self) -> &[u8; 65] {
        &self.0
    }
}

/// An Ed25519 public key's 32 bytes (RFC 8032): a compressed point. Whether it's a point on the curve is the provider's
/// to check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ed25519Point([u8; 32]);

impl Ed25519Point {
    /// The key's 32 bytes.
    #[must_use]
    pub const fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }
}

/// A public key of one of the [`Algorithm`]s.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Public {
    Es256(P256Point),
    EdDsa(Ed25519Point),
}

impl Public {
    /// Reads the key the browser gave as `SubjectPublicKeyInfo`, for the algorithm it reported, or
    /// `None` when it isn't that algorithm's header followed by a key of its length.
    pub(crate) fn read(algorithm: Algorithm, public_key: &[u8]) -> Option<Self> {
        match algorithm {
            Algorithm::Es256 => public_key
                .strip_prefix(P256_HEADER.as_slice())?
                .try_into()
                .ok()
                .map(|point| Self::Es256(P256Point(point))),
            Algorithm::EdDsa => public_key
                .strip_prefix(ED25519_HEADER.as_slice())?
                .try_into()
                .ok()
                .map(|key| Self::EdDsa(Ed25519Point(key))),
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
            Some(Public::EdDsa(Ed25519Point([7; 32])))
        );
        let p256 = [P256_HEADER.as_slice(), &[4; 65]].concat();
        assert_eq!(
            Public::read(Algorithm::Es256, &p256),
            Some(Public::Es256(P256Point([4; 65])))
        );
    }

    #[test]
    fn refuses_another_header_or_length() {
        let short = [ED25519_HEADER.as_slice(), &[7; 31]].concat();
        let long = [ED25519_HEADER.as_slice(), &[7; 33]].concat();
        let other = [P256_HEADER.as_slice(), &[4; 65]].concat();
        assert_eq!(Public::read(Algorithm::EdDsa, &short), None);
        assert_eq!(Public::read(Algorithm::EdDsa, &long), None);
        assert_eq!(Public::read(Algorithm::EdDsa, &other), None);
        assert_eq!(Public::read(Algorithm::Es256, &[4; 65]), None);
    }
}
