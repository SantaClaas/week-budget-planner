//! The cryptography the check runs on, behind a seam, so another library can take its place.
//!
//! A [`Provider`] makes its own key from the record's (see [`key`]), checks a signature with it and hashes with SHA-256.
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

use crate::key;

/// A library that does the check's cryptography.
pub trait Provider {
    /// Its own form of a key the record holds, a [`key::Public`].
    type PublicKey;

    /// Its own key from the record's, or `None` when the bytes aren't a key of the curve.
    fn read_key(key: &key::Public) -> Option<Self::PublicKey>;

    /// Whether the signature over the signed bytes matches the key. A signature that isn't one of
    /// the key's algorithm doesn't.
    fn is_signed_by(key: &Self::PublicKey, signed: &[u8], signature: &[u8]) -> bool;

    /// The SHA-256 of the bytes.
    fn hash(data: &[u8]) -> [u8; 32];
}
