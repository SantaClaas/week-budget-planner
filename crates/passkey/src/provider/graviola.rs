//! graviola (<https://github.com/ctz/graviola>): formally verified assembly from s2n-bignum for the
//! curves. Its signatures build only on `x86_64` and `aarch64`, so it can't run in the browser; it's
//! here for native builds, such as the server, and to cross-check `RustCrypto` in the tests.

use graviola::hashing::{Hash as _, Sha256};
use graviola::signing::ecdsa::{P256, VerifyingKey};
use graviola::signing::eddsa::Ed25519VerifyingKey;

use super::Provider;
use crate::key::{self, ED25519_SMALL_ORDER};

/// The provider from graviola.
#[derive(Debug, Clone, Copy)]
pub struct Graviola;

/// A public key of one of the algorithms the check takes. graviola's P-256 key keeps a table of
/// precomputed points, so it's boxed.
pub enum PublicKey {
    P256(Box<VerifyingKey<P256>>),
    Ed25519(Ed25519VerifyingKey),
}

impl Provider for Graviola {
    type PublicKey = PublicKey;
    type Error = graviola::Error;

    fn read_key(key: &key::Public) -> Result<PublicKey, Self::Error> {
        match key {
            key::Public::Es256(point) => {
                VerifyingKey::<P256>::from_x962_uncompressed(point.as_bytes())
                    .map(|verifying| PublicKey::P256(Box::new(verifying)))
            }
            key::Public::EdDsa(bytes) => {
                Ed25519VerifyingKey::from_bytes(bytes.as_bytes()).map(PublicKey::Ed25519)
            }
        }
    }

    fn verify(key: &PublicKey, signed: &[u8], signature: &[u8]) -> Result<(), Self::Error> {
        match key {
            PublicKey::P256(key) => key.verify_asn1::<Sha256>(&[signed], signature),
            // graviola's check isn't strict, so a small-order R is refused here as a bad
            // signature, as ed25519-dalek's `verify_strict` does; the key can't be one (see
            // key.rs). R, the signature's commitment, is its first 32 bytes; a shorter signature
            // is left to graviola, which refuses its length.
            PublicKey::Ed25519(key) => {
                let is_small_order = signature
                    .first_chunk::<32>()
                    .is_some_and(|commitment| ED25519_SMALL_ORDER.contains(commitment));
                if is_small_order {
                    return Err(graviola::Error::BadSignature);
                }

                key.verify(signature, signed)
            }
        }
    }

    fn hash(data: &[u8]) -> [u8; 32] {
        let output = Sha256::hash(data);
        let mut hash = [0; 32];
        hash.copy_from_slice(output.as_ref());
        hash
    }
}
