//! Checks a passkey's answer against a challenge the verifier didn't issue itself (see Who may
//! change the group in docs/spec/self-service.md): any device of a group checks a change to its
//! device list against the passkey's record the group holds, long after the change was signed, with
//! no server and no session that issued the challenge. The challenge is a hash of the change, so
//! the answer covers the change and nothing else.
//!
//! The steps are those of Verifying an Authentication Assertion in WebAuthn Level 3
//! (<https://www.w3.org/TR/webauthn-3/#sctn-verifying-assertion>), on `RustCrypto`'s signatures.
//! Maintained WebAuthn libraries were weighed and left out: webauthn-rs-core draws the challenge
//! itself and keeps it in a state only it builds, and `webauthn_rp` draws 128-bit challenges itself,
//! too short for a hash of the change.

mod authenticator_data;
mod client_data;
pub mod key;
pub mod provider;

use thiserror::Error;

use crate::key::Algorithm;
use crate::provider::{Provider, RustCrypto};

/// The error of the default provider, `RustCrypto`.
type DefaultError = <RustCrypto as Provider>::Error;

/// Why a passkey's record couldn't be read. `E` is the provider's error (see [`Provider::Error`]).
#[derive(Debug, Error)]
pub enum InvalidRecord<E = DefaultError> {
    /// The credential's id is empty.
    #[error("the credential's id is empty")]
    EmptyId,
    /// The key's COSE algorithm isn't one the check takes: ES256 (-7) or `EdDSA` (-8).
    #[error("COSE algorithm {0} isn't ES256 (-7) or EdDSA (-8)")]
    UnknownAlgorithm(i64),
    /// The key isn't a `SubjectPublicKeyInfo` of its algorithm.
    #[error("the key isn't a SubjectPublicKeyInfo of its algorithm")]
    UnreadableKey(#[from] key::Unreadable),
    /// The provider couldn't make a key of its curve from the bytes.
    #[error("the key isn't a point of its curve")]
    NotAPoint(#[source] E),
}

/// Why a passkey's answer was refused. Each is a reason to refuse the change it came with whole.
/// `E` is the provider's error (see [`Provider::Error`]).
#[derive(Debug, Error)]
pub enum Refused<E = DefaultError> {
    /// The answer came from another credential than the record's.
    #[error("the answer came from another credential")]
    OtherCredential,
    /// The client data isn't JSON with a type, a challenge and an origin.
    #[error("the client data isn't JSON with a type, a challenge and an origin")]
    UnreadableClientData(#[source] serde_json::Error),
    /// The client data is for something other than an assertion, such as a registration.
    #[error("the client data isn't for an assertion")]
    NotAnAssertion,
    /// The client data's challenge isn't base64url. base64 is built without `std`, so its error
    /// isn't a `std::error::Error` that could be the source: it's in the message instead.
    #[error("the client data's challenge isn't base64url: {0}")]
    UnreadableChallenge(base64::DecodeError),
    /// The answer is for another challenge, so for another change.
    #[error("the answer is for another challenge")]
    OtherChallenge,
    /// The answer was given on another page than the app's.
    #[error("the answer was given on another origin")]
    OtherOrigin,
    /// The answer was given inside another site's frame.
    #[error("the answer was given inside another site's frame")]
    CrossOrigin,
    /// The authenticator's data is shorter than its fixed part.
    #[error("the authenticator's data is shorter than 37 bytes")]
    ShortAuthenticatorData,
    /// The passkey answered for another relying party.
    #[error("the passkey answered for another relying party")]
    OtherRelyingParty,
    /// The person wasn't present.
    #[error("the person wasn't present")]
    NotPresent,
    /// The person wasn't verified.
    #[error("the person wasn't verified")]
    NotVerified,
    /// The authenticator says the passkey is backed up but can't be.
    #[error("the passkey is backed up without being eligible for it")]
    InconsistentBackup,
    /// The signature doesn't match the key and the signed data, or isn't one of the key's
    /// algorithm: the provider's error says which.
    #[error("the signature doesn't match")]
    WrongSignature(#[source] E),
}

/// A passkey's record, as the group keeps it: the credential's id and its public key, read by the
/// provider that checks answers with it.
pub struct Record<P: Provider = RustCrypto> {
    id: Box<[u8]>,
    key: P::PublicKey,
}

impl<P: Provider> Record<P> {
    /// Reads a record from what the browser gave at registration: the credential's raw id, the
    /// key's COSE algorithm (`getPublicKeyAlgorithm()`) and the key as `SubjectPublicKeyInfo`
    /// (`getPublicKey()`).
    ///
    /// # Errors
    ///
    /// [`InvalidRecord`] when the id is empty, the algorithm isn't ES256 or `EdDSA`, or the key isn't
    /// one of that algorithm, with the provider's error when it's no point of the curve.
    pub fn new(
        id: &[u8],
        algorithm: i64,
        public_key: &[u8],
    ) -> Result<Self, InvalidRecord<P::Error>> {
        if id.is_empty() {
            return Err(InvalidRecord::EmptyId);
        }

        let known = Algorithm::try_from(algorithm)
            .map_err(|key::UnknownAlgorithm(cose)| InvalidRecord::UnknownAlgorithm(cose))?;
        let public = key::Public::read(known, public_key)?;
        let key = P::PublicKey::try_from(public).map_err(InvalidRecord::NotAPoint)?;
        Ok(Self { id: id.into(), key })
    }
}

/// What the answer must be for.
#[derive(Debug, Clone, Copy)]
pub struct Expected<'data> {
    /// The challenge: the hash of the change the answer approves.
    pub challenge: &'data [u8],
    /// The app's origin, as the browser writes it: `https://example.com`.
    pub origin: &'data str,
    /// The relying party ID the passkey belongs to: the app's host.
    pub relying_party: &'data str,
}

/// A passkey's answer, as `navigator.credentials.get()` gives it.
#[derive(Debug, Clone, Copy)]
pub struct Answer<'data> {
    /// The credential's raw id.
    pub credential: &'data [u8],
    /// The client data's JSON, as the browser wrote it.
    pub client_data: &'data [u8],
    /// The authenticator's data.
    pub authenticator_data: &'data [u8],
    /// The signature over the authenticator's data and the client data's hash.
    pub signature: &'data [u8],
}

/// Checks a passkey's answer against the record and what it must be for.
///
/// # Errors
///
/// [`Refused`] with the first check that failed, and with the provider's error when it's the
/// signature.
pub fn verify<P: Provider>(
    record: &Record<P>,
    expected: &Expected<'_>,
    answer: &Answer<'_>,
) -> Result<(), Refused<P::Error>> {
    if *record.id != *answer.credential {
        return Err(Refused::OtherCredential);
    }

    client_data::check(answer.client_data, expected)?;
    authenticator_data::check::<P>(answer.authenticator_data, expected.relying_party)?;
    let signed = [
        answer.authenticator_data,
        P::hash(answer.client_data).as_slice(),
    ]
    .concat();
    P::verify(&record.key, &signed, answer.signature).map_err(Refused::WrongSignature)
}

#[cfg(test)]
mod tests;
