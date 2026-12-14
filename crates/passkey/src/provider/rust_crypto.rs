//! `RustCrypto`'s `p256`, `ed25519-dalek` and `sha2`: pure Rust, so it builds for the browser too.
//! Both curves fail with the same error, the `signature` crate's, which `p256` and `ed25519-dalek`
//! each name for themselves.

use p256::ecdsa::signature::Verifier as _;
use sha2::{Digest as _, Sha256};

use super::Provider;
use crate::key;

/// The default provider, from `RustCrypto`.
#[derive(Debug, Clone, Copy)]
pub struct RustCrypto;

/// A public key of one of the algorithms the check takes.
#[derive(Debug, Clone)]
pub enum PublicKey {
    P256(p256::ecdsa::VerifyingKey),
    Ed25519(ed25519_dalek::VerifyingKey),
}

impl TryFrom<key::Public> for PublicKey {
    type Error = p256::ecdsa::Error;

    fn try_from(key: key::Public) -> Result<Self, Self::Error> {
        match key {
            key::Public::Es256(point) => {
                p256::ecdsa::VerifyingKey::from_sec1_bytes(point.as_bytes()).map(Self::P256)
            }
            key::Public::EdDsa(bytes) => {
                ed25519_dalek::VerifyingKey::from_bytes(bytes.as_bytes()).map(Self::Ed25519)
            }
        }
    }
}

impl Provider for RustCrypto {
    type Error = p256::ecdsa::Error;
    type PublicKey = PublicKey;

    fn verify(key: &PublicKey, signed: &[u8], signature: &[u8]) -> Result<(), Self::Error> {
        match key {
            PublicKey::P256(key) => {
                let parsed = p256::ecdsa::Signature::from_der(signature)?;
                key.verify(signed, &parsed)
            }
            PublicKey::Ed25519(key) => {
                let parsed = ed25519_dalek::Signature::from_slice(signature)?;
                key.verify_strict(signed, &parsed)
            }
        }
    }

    fn hash(data: &[u8]) -> [u8; 32] {
        Sha256::digest(data).into()
    }
}
