//! The passkey's public key, as the group's record keeps it: the COSE algorithm the browser
//! reported and the key as `SubjectPublicKeyInfo`, which `getPublicKey()` gives at registration, so
//! nothing reads CBOR.

use ed25519_dalek::pkcs8::DecodePublicKey as _;
use p256::ecdsa::signature::Verifier as _;

use crate::{InvalidRecord, Refused};

/// ES256: ECDSA on P-256 with SHA-256, COSE algorithm -7. Nearly every passkey uses it.
const ES256: i64 = -7;
/// `EdDSA` with Ed25519, COSE algorithm -8.
const ED_DSA: i64 = -8;

/// A public key of one of the algorithms the check takes.
#[derive(Debug, Clone)]
pub(crate) enum PublicKey {
    P256(p256::ecdsa::VerifyingKey),
    Ed25519(ed25519_dalek::VerifyingKey),
}

impl PublicKey {
    /// Reads the key the browser gave at registration, for the algorithm it reported.
    pub(crate) fn read(algorithm: i64, der: &[u8]) -> Result<Self, InvalidRecord> {
        match algorithm {
            ES256 => p256::ecdsa::VerifyingKey::from_public_key_der(der)
                .map(Self::P256)
                .map_err(|_| InvalidRecord::UnreadableKey),
            ED_DSA => ed25519_dalek::VerifyingKey::from_public_key_der(der)
                .map(Self::Ed25519)
                .map_err(|_| InvalidRecord::UnreadableKey),
            other => Err(InvalidRecord::UnknownAlgorithm(other)),
        }
    }

    /// Checks the signature over the signed bytes: DER for ES256, as WebAuthn sends it, and the
    /// 64 bytes of RFC 8032 for Ed25519, checked strictly.
    pub(crate) fn verify(&self, signed: &[u8], signature: &[u8]) -> Result<(), Refused> {
        match self {
            Self::P256(key) => {
                let parsed = p256::ecdsa::Signature::from_der(signature)
                    .map_err(|_| Refused::UnreadableSignature)?;
                key.verify(signed, &parsed)
                    .map_err(|_| Refused::WrongSignature)
            }
            Self::Ed25519(key) => {
                let parsed = ed25519_dalek::Signature::from_slice(signature)
                    .map_err(|_| Refused::UnreadableSignature)?;
                key.verify_strict(signed, &parsed)
                    .map_err(|_| Refused::WrongSignature)
            }
        }
    }
}
