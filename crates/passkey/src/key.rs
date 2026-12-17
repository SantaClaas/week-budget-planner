//! The passkey's public key as the record keeps it: the raw key of its algorithm, as an array.
//!
//! It's read once from the `SubjectPublicKeyInfo` the browser's `getPublicKey()` gives at
//! registration, with `RustCrypto`'s `spki` and the object identifiers from `const-oid`. Nothing else
//! reads DER, so a provider only gets bytes of the right length, and only has to check that they
//! make a key of its curve.

pub mod ed25519;
pub mod p256;

use const_oid::ObjectIdentifier;
use const_oid::db::{rfc5912, rfc8410};
use spki::SubjectPublicKeyInfoRef;
use thiserror::Error;

/// Why the browser's `SubjectPublicKeyInfo` isn't a key of the algorithm it reported.
#[derive(Debug, Error, Clone, Copy, PartialEq, Eq)]
pub enum Unreadable {
    /// It isn't a `SubjectPublicKeyInfo` in DER.
    #[error("the key isn't a SubjectPublicKeyInfo")]
    NotSubjectPublicKeyInfo(#[source] spki::Error),
    /// It's a key of another algorithm, or another curve, than the one reported.
    #[error("the key is of another algorithm than the one reported")]
    OtherAlgorithm,
    /// The key isn't whole bytes.
    #[error("the key isn't whole bytes")]
    PartialByte,
    /// The key isn't the algorithm's length.
    #[error("the key is {found} bytes, not {expected}")]
    OtherLength {
        /// The key's length.
        found: usize,
        /// The algorithm's.
        expected: usize,
    },
    /// The P-256 point doesn't start with the tag of an uncompressed point.
    #[error("the P-256 point isn't uncompressed")]
    Compressed,
    /// The Ed25519 key's y isn't below the field prime.
    #[error("the Ed25519 key isn't encoded canonically")]
    NotCanonical,
    /// The Ed25519 key is one of the points of small order.
    #[error("the Ed25519 key is a point of small order")]
    SmallOrder,
}

/// The key as an array of its algorithm's length, which the points take: the one place a slice of
/// any length becomes a key.
fn take<const LENGTH: usize>(key: &[u8]) -> Result<[u8; LENGTH], Unreadable> {
    <[u8; LENGTH]>::try_from(key).map_err(|_| Unreadable::OtherLength {
        found: key.len(),
        expected: LENGTH,
    })
}

/// The signature algorithms the check takes, by their COSE numbers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Algorithm {
    /// ECDSA on P-256 with SHA-256, COSE -7, with the signature in DER as WebAuthn sends it.
    /// Nearly every passkey uses it.
    Es256,
    /// `EdDSA` with Ed25519, COSE -8, with the 64 bytes of RFC 8032, checked strictly.
    EdDsa,
}

/// A COSE algorithm number the check doesn't take.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct UnknownAlgorithm(pub(crate) i64);

impl TryFrom<i64> for Algorithm {
    type Error = UnknownAlgorithm;

    /// The algorithm for a COSE number, if the check takes it.
    fn try_from(cose: i64) -> Result<Self, UnknownAlgorithm> {
        match cose {
            -7 => Ok(Self::Es256),
            -8 => Ok(Self::EdDsa),
            _ => Err(UnknownAlgorithm(cose)),
        }
    }
}

impl Algorithm {
    /// The object identifiers of its keys in a `SubjectPublicKeyInfo`: the algorithm's, and the
    /// curve's for an elliptic curve key (RFC 5480). An Ed25519 key has no parameters (RFC 8410).
    const fn identifiers(self) -> (ObjectIdentifier, Option<ObjectIdentifier>) {
        match self {
            Self::Es256 => (rfc5912::ID_EC_PUBLIC_KEY, Some(rfc5912::SECP_256_R_1)),
            Self::EdDsa => (rfc8410::ID_ED_25519, None),
        }
    }
}

/// A public key of one of the algorithms the check takes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Public {
    Es256(p256::Point),
    EdDsa(ed25519::Point),
}

impl Public {
    /// Reads the key the browser gave as `SubjectPublicKeyInfo`, for the algorithm it reported.
    ///
    /// # Errors
    ///
    /// [`Unreadable`] when it isn't a `SubjectPublicKeyInfo` of that algorithm with a key of its
    /// length, or the key's bytes aren't one the check takes (see [`p256::Point`] and
    /// [`ed25519::Point`]).
    pub(crate) fn read(algorithm: Algorithm, public_key: &[u8]) -> Result<Self, Unreadable> {
        let info = SubjectPublicKeyInfoRef::try_from(public_key)
            .map_err(Unreadable::NotSubjectPublicKeyInfo)?;
        let identifiers = info
            .algorithm
            .oids()
            .map_err(|error| Unreadable::NotSubjectPublicKeyInfo(error.into()))?;
        if identifiers != algorithm.identifiers() {
            return Err(Unreadable::OtherAlgorithm);
        }

        let key = info
            .subject_public_key
            .as_bytes()
            .ok_or(Unreadable::PartialByte)?;
        match algorithm {
            Algorithm::Es256 => p256::Point::try_from(take::<65>(key)?).map(Self::Es256),
            Algorithm::EdDsa => ed25519::Point::try_from(take::<32>(key)?).map(Self::EdDsa),
        }
    }
}

/// The key in a `SubjectPublicKeyInfo` of the algorithm, encoded by `spki`, for the tests.
#[cfg(test)]
pub(crate) fn encode(algorithm: Algorithm, key: &[u8]) -> Vec<u8> {
    use spki::der::Encode as _;
    use spki::der::asn1::{AnyRef, BitStringRef};
    use spki::{AlgorithmIdentifier, SubjectPublicKeyInfo};

    let (oid, curve) = algorithm.identifiers();
    let info = SubjectPublicKeyInfo {
        algorithm: AlgorithmIdentifier {
            oid,
            parameters: curve.as_ref().map(AnyRef::from),
        },
        subject_public_key: BitStringRef::from_bytes(key).expect("a key of whole bytes"),
    };
    info.to_der().expect("an encodable key")
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn reads_a_key_of_its_algorithm() {
        assert_eq!(
            Public::read(Algorithm::EdDsa, &encode(Algorithm::EdDsa, &[7; 32])),
            Ok(Public::EdDsa(
                ed25519::Point::try_from([7; 32]).expect("a key")
            ))
        );
        assert_eq!(
            Public::read(Algorithm::Es256, &encode(Algorithm::Es256, &[4; 65])),
            Ok(Public::Es256(
                p256::Point::try_from([4; 65]).expect("a point")
            ))
        );
    }

    #[test]
    fn reads_what_the_libraries_encode() {
        use ::p256::pkcs8::EncodePublicKey as _;

        let p256 = ::p256::ecdsa::SigningKey::from_slice(&[7; 32]).expect("a valid scalar");
        let p256_der = p256
            .verifying_key()
            .to_public_key_der()
            .expect("an encodable key");
        assert!(Public::read(Algorithm::Es256, p256_der.as_bytes()).is_ok());
        let ed25519 = ed25519_dalek::SigningKey::from_bytes(&[9; 32]);
        let ed25519_der = ed25519
            .verifying_key()
            .to_public_key_der()
            .expect("an encodable key");
        assert!(Public::read(Algorithm::EdDsa, ed25519_der.as_bytes()).is_ok());
    }

    #[test]
    fn refuses_a_key_of_another_length() {
        assert_eq!(
            Public::read(Algorithm::EdDsa, &encode(Algorithm::EdDsa, &[7; 31])),
            Err(Unreadable::OtherLength {
                found: 31,
                expected: 32
            })
        );
        assert_eq!(
            Public::read(Algorithm::Es256, &encode(Algorithm::Es256, &[4; 33])),
            Err(Unreadable::OtherLength {
                found: 33,
                expected: 65
            })
        );
    }

    #[test]
    fn refuses_a_key_of_another_algorithm() {
        assert_eq!(
            Public::read(Algorithm::Es256, &encode(Algorithm::EdDsa, &[7; 32])),
            Err(Unreadable::OtherAlgorithm)
        );
        assert_eq!(
            Public::read(Algorithm::EdDsa, &encode(Algorithm::Es256, &[4; 65])),
            Err(Unreadable::OtherAlgorithm)
        );
    }

    #[test]
    fn refuses_what_is_not_der() {
        assert!(matches!(
            Public::read(Algorithm::Es256, &[4; 65]),
            Err(Unreadable::NotSubjectPublicKeyInfo(_))
        ));
    }
}
