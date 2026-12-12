//! The cryptography the check runs on, behind a seam, so another library can take its place.
//!
//! A [`Provider`] reads the passkey's key, checks a signature with it and hashes with SHA-256.
//! [`RustCrypto`] is the default, and the only one built for the browser. `Graviola`, with the
//! `graviola` feature, builds only on `x86_64` and `aarch64`, where its signatures are; the tests
//! run the same answers through both.

#[cfg(all(
    feature = "graviola",
    any(target_arch = "x86_64", target_arch = "aarch64")
))]
mod graviola;
mod rust_crypto;

#[cfg(all(
    feature = "graviola",
    any(target_arch = "x86_64", target_arch = "aarch64")
))]
pub use self::graviola::Graviola;
pub use self::rust_crypto::RustCrypto;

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

/// A library that does the check's cryptography.
pub trait Provider {
    /// A public key of one of the [`Algorithm`]s.
    type PublicKey;

    /// Reads a key the browser gave as `SubjectPublicKeyInfo`, or `None` when it isn't one of the
    /// algorithm.
    fn read_key(algorithm: Algorithm, public_key: &[u8]) -> Option<Self::PublicKey>;

    /// Whether the signature over the signed bytes matches the key. A signature that isn't one of
    /// the key's algorithm doesn't.
    fn is_signed_by(key: &Self::PublicKey, signed: &[u8], signature: &[u8]) -> bool;

    /// The SHA-256 of the bytes.
    fn hash(data: &[u8]) -> [u8; 32];
}
