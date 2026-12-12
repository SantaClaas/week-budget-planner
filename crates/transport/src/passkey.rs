//! The passkey check, for the app: whether a passkey's answer approves a change to the group's
//! device list (see crates/passkey). It lives in this module because the check is Rust and this is
//! the app's one WebAssembly module; it needs no node.

use wasm_bindgen::prelude::wasm_bindgen;
use week_budget_planner_passkey::{Answer, Expected, Record};

use crate::failure::{Failure, Type};

/// A passkey's record, as the group keeps it.
#[wasm_bindgen]
pub struct PasskeyRecord(Record);

#[wasm_bindgen]
impl PasskeyRecord {
    /// Reads a record from what the browser gave at registration.
    ///
    /// * `id` - The credential's raw id.
    /// * `algorithm` - The key's COSE algorithm, `getPublicKeyAlgorithm()`: -7 or -8.
    /// * `public_key` - The key as `SubjectPublicKeyInfo`, `getPublicKey()`.
    ///
    /// # Errors
    ///
    /// [`Type::Invalid`] when the id is empty, or the key isn't one the check takes.
    #[wasm_bindgen(constructor)]
    pub fn new(id: &[u8], algorithm: i32, public_key: &[u8]) -> Result<Self, Failure> {
        Record::new(id, i64::from(algorithm), public_key)
            .map(Self)
            .map_err(|error| Failure::new(Type::Invalid, error))
    }
}

/// A passkey's answer, as `navigator.credentials.get()` gives it.
#[wasm_bindgen]
pub struct PasskeyAnswer {
    credential: Box<[u8]>,
    client_data: Box<[u8]>,
    authenticator_data: Box<[u8]>,
    signature: Box<[u8]>,
}

#[wasm_bindgen]
impl PasskeyAnswer {
    /// Keeps the answer's parts: the credential's raw id, `clientDataJSON`, `authenticatorData` and
    /// `signature`.
    #[wasm_bindgen(constructor)]
    #[must_use]
    pub fn new(
        credential: &[u8],
        client_data: &[u8],
        authenticator_data: &[u8],
        signature: &[u8],
    ) -> Self {
        Self {
            credential: credential.into(),
            client_data: client_data.into(),
            authenticator_data: authenticator_data.into(),
            signature: signature.into(),
        }
    }
}

/// Checks a passkey's answer against the record and what it must be for.
///
/// * `challenge` - The hash of the change the answer approves.
/// * `origin` - The app's origin, such as `https://example.com`.
/// * `relying_party` - The relying party ID the passkey belongs to: the app's host.
///
/// # Errors
///
/// [`Type::Refused`] with the first check that failed.
#[wasm_bindgen(js_name = verifyPasskey)]
pub fn verify_passkey(
    record: &PasskeyRecord,
    challenge: &[u8],
    origin: &str,
    relying_party: &str,
    answer: &PasskeyAnswer,
) -> Result<(), Failure> {
    let expected = Expected {
        challenge,
        origin,
        relying_party,
    };
    let answer = Answer {
        credential: &answer.credential,
        client_data: &answer.client_data,
        authenticator_data: &answer.authenticator_data,
        signature: &answer.signature,
    };
    week_budget_planner_passkey::verify(&record.0, &expected, &answer)
        .map_err(|error| Failure::new(Type::Refused, error))
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn refuses_a_record_it_cannot_read() {
        let failure = PasskeyRecord::new(b"credential", -257, &[]).err().unwrap();
        assert_eq!(failure.r#type(), Type::Invalid);
    }

    #[test]
    fn refuses_an_answer_as_refused() {
        // The Ed25519 public key whose secret is 32 zero bytes.
        let mut der = vec![
            0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
        ];
        der.extend_from_slice(&[
            0x3b, 0x6a, 0x27, 0xbc, 0xce, 0xb6, 0xa4, 0x2d, 0x62, 0xa3, 0xa8, 0xd0, 0x2a, 0x6f,
            0x0d, 0x73, 0x65, 0x32, 0x15, 0x77, 0x1d, 0xe2, 0x43, 0xa6, 0x3a, 0xc0, 0x48, 0xa1,
            0x8b, 0x59, 0xda, 0x29,
        ]);
        let record = PasskeyRecord::new(b"credential", -8, &der).unwrap();
        let answer = PasskeyAnswer::new(b"other", b"{}", &[], &[]);
        let failure = verify_passkey(
            &record,
            b"challenge",
            "https://a.example",
            "a.example",
            &answer,
        )
        .unwrap_err();
        assert_eq!(failure.r#type(), Type::Refused);
        assert_eq!(failure.message(), "the answer came from another credential");
    }
}
