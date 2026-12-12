//! `RustCrypto`'s `p256`, `ed25519-dalek` and `sha2`: pure Rust, so it builds for the browser too.

use ed25519_dalek::pkcs8::DecodePublicKey as _;
use p256::ecdsa::signature::Verifier as _;
use sha2::{Digest as _, Sha256};

use super::{Algorithm, Provider};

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

    fn read_key(algorithm: Algorithm, public_key: &[u8]) -> Option<PublicKey> {
        match algorithm {
            Algorithm::Es256 => p256::ecdsa::VerifyingKey::from_public_key_der(public_key)
                .ok()
                .map(PublicKey::P256),
            Algorithm::EdDsa => ed25519_dalek::VerifyingKey::from_public_key_der(public_key)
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
