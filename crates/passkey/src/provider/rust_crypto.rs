//! `RustCrypto`'s `p256`, `ed25519-dalek` and `sha2`: pure Rust, so it builds for the browser too.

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

impl Provider for RustCrypto {
    type PublicKey = PublicKey;

    fn read_key(key: &key::Public) -> Option<PublicKey> {
        match key {
            key::Public::Es256(point) => {
                p256::ecdsa::VerifyingKey::from_sec1_bytes(point.as_bytes())
                    .ok()
                    .map(PublicKey::P256)
            }
            key::Public::EdDsa(bytes) => ed25519_dalek::VerifyingKey::from_bytes(bytes.as_bytes())
                .ok()
                .map(PublicKey::Ed25519),
        }
    }

    fn is_signed_by(key: &PublicKey, signed: &[u8], signature: &[u8]) -> bool {
        match key {
            PublicKey::P256(key) => p256::ecdsa::Signature::from_der(signature)
                .is_ok_and(|parsed| key.verify(signed, &parsed).is_ok()),
            PublicKey::Ed25519(key) => ed25519_dalek::Signature::from_slice(signature)
                .is_ok_and(|parsed| key.verify_strict(signed, &parsed).is_ok()),
        }
    }

    fn hash(data: &[u8]) -> [u8; 32] {
        Sha256::digest(data).into()
    }
}
