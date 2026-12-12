//! graviola (<https://github.com/ctz/graviola>): formally verified assembly from s2n-bignum for the
//! curves. Its signatures build only on `x86_64` and `aarch64`, so it can't run in the browser; it's
//! here for native builds, such as the server, and to cross-check `RustCrypto` in the tests.

use graviola::hashing::{Hash as _, Sha256};
use graviola::signing::ecdsa::{P256, VerifyingKey};
use graviola::signing::eddsa::Ed25519VerifyingKey;

use super::{Algorithm, Provider};

/// The `SubjectPublicKeyInfo` header of an uncompressed P-256 point (RFC 5480), which graviola
/// doesn't read itself: the point follows it.
const P256_HEADER: [u8; 26] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
    0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];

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

    fn read_key(algorithm: Algorithm, public_key: &[u8]) -> Option<PublicKey> {
        match algorithm {
            Algorithm::Es256 => public_key
                .strip_prefix(P256_HEADER.as_slice())
                .and_then(|point| VerifyingKey::<P256>::from_x962_uncompressed(point).ok())
                .map(|key| PublicKey::P256(Box::new(key))),
            Algorithm::EdDsa => Ed25519VerifyingKey::from_spki_der(public_key)
                .ok()
                .map(PublicKey::Ed25519),
        }
    }

    fn is_signed_by(key: &PublicKey, signed: &[u8], signature: &[u8]) -> bool {
        match key {
            PublicKey::P256(key) => key.verify_asn1::<Sha256>(&[signed], signature).is_ok(),
            PublicKey::Ed25519(key) => key.verify(signature, signed).is_ok(),
        }
    }

    fn hash(data: &[u8]) -> [u8; 32] {
        let output = Sha256::hash(data);
        let mut hash = [0; 32];
        hash.copy_from_slice(output.as_ref());
        hash
    }
}
