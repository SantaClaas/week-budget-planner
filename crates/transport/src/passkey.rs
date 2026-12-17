//! The passkey check, for the app: whether a passkey's answer approves a change to the group's
//! device list (see crates/passkey). It lives in this module because the check is Rust and this is
//! the app's one WebAssembly module; it needs no node.

use wasm_bindgen::prelude::wasm_bindgen;
use week_budget_planner_passkey::{Answer, Expected, Record};

use crate::failure::Failure;

/// A passkey's record, as the group keeps it, read once, with the app's origin and relying party
/// ID it checks answers for. An answer's parts are borrowed for the check, not copied.
#[wasm_bindgen]
pub struct PasskeyVerifier {
    record: Record,
    origin: String,
    relying_party: String,
}

#[wasm_bindgen]
impl PasskeyVerifier {
    /// Reads a record from what the browser gave at registration.
    ///
    /// * `id` - The credential's raw id.
    /// * `algorithm` - The key's COSE algorithm, `getPublicKeyAlgorithm()`: -7 or -8.
    /// * `public_key` - The key as `SubjectPublicKeyInfo`, `getPublicKey()`.
    /// * `origin` - The app's origin, such as `https://example.com`.
    /// * `relying_party` - The relying party ID the passkey belongs to: the app's host.
    ///
    /// # Errors
    ///
    /// [`crate::Type::Invalid`] when the id is empty, or the key isn't one the check takes.
    #[wasm_bindgen(constructor)]
    pub fn new(
        id: &[u8],
        algorithm: i32,
        public_key: &[u8],
        origin: String,
        relying_party: String,
    ) -> Result<Self, Failure> {
        Ok(Self {
            record: Record::new(id, i64::from(algorithm), public_key)?,
            origin,
            relying_party,
        })
    }

    /// Checks a passkey's answer, as `navigator.credentials.get()` gave it, against the record.
    ///
    /// * `challenge` - The hash of the change the answer approves.
    /// * `credential` - The answering credential's raw id.
    /// * `client_data` - `clientDataJSON`.
    /// * `authenticator_data` - `authenticatorData`.
    /// * `signature` - `signature`.
    ///
    /// # Errors
    ///
    /// [`crate::Type::Refused`] with the first check that failed.
    pub fn verify(
        &self,
        challenge: &[u8],
        credential: &[u8],
        client_data: &[u8],
        authenticator_data: &[u8],
        signature: &[u8],
    ) -> Result<(), Failure> {
        let expected = Expected {
            challenge,
            origin: &self.origin,
            relying_party: &self.relying_party,
        };
        let answer = Answer {
            credential,
            client_data,
            authenticator_data,
            signature,
        };
        Ok(week_budget_planner_passkey::verify(
            &self.record,
            &expected,
            &answer,
        )?)
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use crate::Type;

    /// The Ed25519 public key whose secret is 32 zero bytes, as `SubjectPublicKeyInfo`.
    const PUBLIC_KEY: [u8; 44] = [
        0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00, 0x3b, 0x6a, 0x27,
        0xbc, 0xce, 0xb6, 0xa4, 0x2d, 0x62, 0xa3, 0xa8, 0xd0, 0x2a, 0x6f, 0x0d, 0x73, 0x65, 0x32,
        0x15, 0x77, 0x1d, 0xe2, 0x43, 0xa6, 0x3a, 0xc0, 0x48, 0xa1, 0x8b, 0x59, 0xda, 0x29,
    ];

    fn create(algorithm: i32) -> Result<PasskeyVerifier, Failure> {
        PasskeyVerifier::new(
            b"credential",
            algorithm,
            &PUBLIC_KEY,
            "https://a.example".into(),
            "a.example".into(),
        )
    }

    #[test]
    fn refuses_a_record_it_cannot_read() {
        let failure = create(-257).err().unwrap();
        assert_eq!(failure.r#type(), Type::Invalid);
    }

    #[test]
    fn refuses_an_answer_as_refused() {
        let verifier = create(-8).unwrap();
        let failure = verifier
            .verify(b"challenge", b"other", b"{}", &[], &[])
            .unwrap_err();
        assert_eq!(failure.r#type(), Type::Refused);
        assert_eq!(failure.message(), "the answer came from another credential");
    }
}
