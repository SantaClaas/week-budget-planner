//! The cryptography the check runs on, behind a seam, so another library can take its place.
//!
//! A [`Provider`] makes its own key from the record's (see [`key`]), checks a signature with it and
//! hashes with SHA-256. What fails comes back as the library's own error, for the caller to read.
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

    /// The library's own error, passed on as it is.
    type Error: core::error::Error + Send + Sync + 'static;

    /// Its own key from the record's.
    ///
    /// # Errors
    ///
    /// The library's, when the bytes aren't a key of the curve.
    fn read_key(key: &key::Public) -> Result<Self::PublicKey, Self::Error>;

    /// Checks that the signature over the signed bytes matches the key.
    ///
    /// # Errors
    ///
    /// The library's, when the signature isn't one of the key's algorithm, or doesn't match.
    fn verify(key: &Self::PublicKey, signed: &[u8], signature: &[u8]) -> Result<(), Self::Error>;

    /// The SHA-256 of the bytes.
    fn hash(data: &[u8]) -> [u8; 32];
}
