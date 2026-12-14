//! Answers built here with keys from fixed bytes, signed the way an authenticator signs, so each
//! test changes one thing and sees the check refuse it. With the `graviola` feature, every answer
//! also goes through graviola, which has to come to the same outcome as `RustCrypto`.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ed25519_dalek::Signer as _;
use sha2::{Digest as _, Sha256};

use super::key::Unreadable;
#[cfg(all(
    feature = "graviola",
    any(target_arch = "x86_64", target_arch = "aarch64")
))]
use super::provider::Graviola;
use super::provider::{Provider, RustCrypto};
use super::{Answer, Expected, InvalidRecord, Record, Refused, verify};

/// Asserts that a value matches a pattern, and shows the value when it doesn't. The errors carry
/// the libraries' own, which can't be compared, so the tests match on the variant.
macro_rules! assert_matches {
    ($value:expr, $pattern:pat $(,)?) => {{
        let value = $value;
        assert!(matches!(value, $pattern), "{value:?}");
    }};
}

const CREDENTIAL: &[u8] = b"credential";
const CHALLENGE: &[u8] = b"the hash of the change, 32 bytes";
const ORIGIN: &str = "https://planner.example";
const RELYING_PARTY: &str = "planner.example";
/// User present and user verified.
const FLAGS: u8 = 0x05;
/// The `SubjectPublicKeyInfo` header of an uncompressed P-256 point (RFC 5480).
const P256_HEADER: [u8; 26] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
    0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];
/// The `SubjectPublicKeyInfo` header of an Ed25519 key (RFC 8410).
const ED25519_HEADER: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];

enum Key {
    P256(p256::ecdsa::SigningKey),
    Ed25519(ed25519_dalek::SigningKey),
}

impl Key {
    fn create_p256() -> Self {
        Self::P256(p256::ecdsa::SigningKey::from_slice(&[7; 32]).expect("a valid scalar"))
    }

    fn create_ed25519() -> Self {
        Self::Ed25519(ed25519_dalek::SigningKey::from_bytes(&[9; 32]))
    }

    fn create_record<P: Provider>(&self) -> Record<P> {
        match self {
            Self::P256(key) => {
                let point = key.verifying_key().to_sec1_point(false);
                let der = [P256_HEADER.as_slice(), point.as_bytes()].concat();
                Record::new(CREDENTIAL, -7, &der).expect("a P-256 key")
            }
            Self::Ed25519(key) => {
                let der = [ED25519_HEADER.as_slice(), key.verifying_key().as_bytes()].concat();
                Record::new(CREDENTIAL, -8, &der).expect("an Ed25519 key")
            }
        }
    }

    fn sign(&self, signed: &[u8]) -> Vec<u8> {
        match self {
            Self::P256(key) => {
                let signature: p256::ecdsa::Signature = key.sign(signed);
                signature.to_der().as_bytes().to_vec()
            }
            Self::Ed25519(key) => key.sign(signed).to_bytes().to_vec(),
        }
    }
}

struct Parts {
    client_data: Vec<u8>,
    authenticator_data: Vec<u8>,
    signature: Vec<u8>,
}

impl Parts {
    fn answer(&self) -> Answer<'_> {
        Answer {
            credential: CREDENTIAL,
            client_data: &self.client_data,
            authenticator_data: &self.authenticator_data,
            signature: &self.signature,
        }
    }
}

/// Client data as a browser writes it. `ceremony` is its `type`: `webauthn.get` for an assertion.
fn create_client_data(ceremony: &str, challenge: &[u8], origin: &str, extra: &str) -> Vec<u8> {
    let challenge = URL_SAFE_NO_PAD.encode(challenge);
    format!(r#"{{"type":"{ceremony}","challenge":"{challenge}","origin":"{origin}"{extra}}}"#)
        .into_bytes()
}

fn create_authenticator_data(relying_party: &str, flags: u8) -> Vec<u8> {
    let mut data = Sha256::digest(relying_party).to_vec();
    data.push(flags);
    // The signature counter, which synced passkeys keep at zero.
    data.extend_from_slice(&[0; 4]);
    data
}

fn sign_parts(key: &Key, client_data: Vec<u8>, authenticator_data: Vec<u8>) -> Parts {
    let signed = [
        authenticator_data.as_slice(),
        Sha256::digest(&client_data).as_slice(),
    ]
    .concat();
    Parts {
        signature: key.sign(&signed),
        client_data,
        authenticator_data,
    }
}

fn sign_valid(key: &Key) -> Parts {
    sign_parts(
        key,
        create_client_data("webauthn.get", CHALLENGE, ORIGIN, ""),
        create_authenticator_data(RELYING_PARTY, FLAGS),
    )
}

fn expect() -> Expected<'static> {
    Expected {
        challenge: CHALLENGE,
        origin: ORIGIN,
        relying_party: RELYING_PARTY,
    }
}

/// The check's outcome: `None` when it approves the answer, or why it refused it.
fn check(key: &Key, parts: &Parts) -> Option<Refused> {
    let outcome = verify(
        &key.create_record::<RustCrypto>(),
        &expect(),
        &parts.answer(),
    )
    .err();
    #[cfg(all(
        feature = "graviola",
        any(target_arch = "x86_64", target_arch = "aarch64")
    ))]
    assert_eq!(
        verify(&key.create_record::<Graviola>(), &expect(), &parts.answer())
            .err()
            .map(|refused| refused.to_string()),
        outcome.as_ref().map(ToString::to_string),
        "graviola and RustCrypto disagree"
    );
    outcome
}

/// Asserts that the check approved the answer, and shows why it didn't otherwise.
fn assert_approved(key: &Key, parts: &Parts) {
    let outcome = check(key, parts);
    assert!(outcome.is_none(), "{outcome:?}");
}

/// Reads a record with `RustCrypto`, and with graviola too where it's built, which has to agree.
fn read_record(id: &[u8], algorithm: i64, public_key: &[u8]) -> Option<InvalidRecord> {
    let outcome = Record::<RustCrypto>::new(id, algorithm, public_key).err();
    #[cfg(all(
        feature = "graviola",
        any(target_arch = "x86_64", target_arch = "aarch64")
    ))]
    assert_eq!(
        Record::<Graviola>::new(id, algorithm, public_key)
            .err()
            .map(|invalid| invalid.to_string()),
        outcome.as_ref().map(ToString::to_string),
        "graviola and RustCrypto disagree"
    );
    outcome
}

#[test]
fn accepts_an_es256_answer() {
    let key = Key::create_p256();
    assert_approved(&key, &sign_valid(&key));
}

#[test]
fn accepts_an_ed25519_answer() {
    let key = Key::create_ed25519();
    assert_approved(&key, &sign_valid(&key));
}

#[test]
fn accepts_client_data_with_more_fields_and_same_origin_frames() {
    let key = Key::create_p256();
    let client_data = create_client_data(
        "webauthn.get",
        CHALLENGE,
        ORIGIN,
        r#","crossOrigin":false,"other_keys_can_be_added_here":"do not compare clientDataJSON against a template""#,
    );
    let parts = sign_parts(
        &key,
        client_data,
        create_authenticator_data(RELYING_PARTY, FLAGS),
    );
    assert_approved(&key, &parts);
}

#[test]
fn refuses_an_empty_credential_id() {
    assert_matches!(read_record(&[], -7, &[]), Some(InvalidRecord::EmptyId));
}

#[test]
fn refuses_an_algorithm_it_does_not_take() {
    assert_matches!(
        read_record(CREDENTIAL, -257, &[]),
        Some(InvalidRecord::UnknownAlgorithm(-257))
    );
}

#[test]
fn refuses_a_key_of_another_algorithm() {
    let Key::Ed25519(key) = Key::create_ed25519() else {
        unreachable!()
    };
    let der = [ED25519_HEADER.as_slice(), key.verifying_key().as_bytes()].concat();
    assert_matches!(
        read_record(CREDENTIAL, -7, &der),
        Some(InvalidRecord::UnreadableKey(Unreadable::OtherHeader))
    );
}

#[test]
fn refuses_another_credential() {
    let key = Key::create_p256();
    let parts = sign_valid(&key);
    let answer = Answer {
        credential: b"other",
        ..parts.answer()
    };
    assert_matches!(
        verify(&key.create_record::<RustCrypto>(), &expect(), &answer),
        Err(Refused::OtherCredential)
    );
}

#[test]
fn refuses_client_data_that_is_not_json() {
    let key = Key::create_p256();
    let parts = sign_parts(
        &key,
        b"not json".to_vec(),
        create_authenticator_data(RELYING_PARTY, FLAGS),
    );
    assert_matches!(check(&key, &parts), Some(Refused::UnreadableClientData(_)));
}

#[test]
fn refuses_a_registration() {
    let key = Key::create_p256();
    let parts = sign_parts(
        &key,
        create_client_data("webauthn.create", CHALLENGE, ORIGIN, ""),
        create_authenticator_data(RELYING_PARTY, FLAGS),
    );
    assert_matches!(check(&key, &parts), Some(Refused::NotAnAssertion));
}

#[test]
fn refuses_a_challenge_that_is_not_base64url() {
    let key = Key::create_p256();
    let client_data =
        format!(r#"{{"type":"webauthn.get","challenge":"not base64!","origin":"{ORIGIN}"}}"#);
    let parts = sign_parts(
        &key,
        client_data.into_bytes(),
        create_authenticator_data(RELYING_PARTY, FLAGS),
    );
    assert_matches!(check(&key, &parts), Some(Refused::UnreadableChallenge(_)));
}

#[test]
fn refuses_another_challenge() {
    let key = Key::create_p256();
    let parts = sign_parts(
        &key,
        create_client_data(
            "webauthn.get",
            b"the hash of another change, too.",
            ORIGIN,
            "",
        ),
        create_authenticator_data(RELYING_PARTY, FLAGS),
    );
    assert_matches!(check(&key, &parts), Some(Refused::OtherChallenge));
}

#[test]
fn refuses_another_origin() {
    let key = Key::create_p256();
    let parts = sign_parts(
        &key,
        create_client_data("webauthn.get", CHALLENGE, "https://other.example", ""),
        create_authenticator_data(RELYING_PARTY, FLAGS),
    );
    assert_matches!(check(&key, &parts), Some(Refused::OtherOrigin));
}

#[test]
fn refuses_an_answer_inside_another_sites_frame() {
    let key = Key::create_p256();
    let parts = sign_parts(
        &key,
        create_client_data(
            "webauthn.get",
            CHALLENGE,
            ORIGIN,
            r#","crossOrigin":true,"topOrigin":"https://other.example""#,
        ),
        create_authenticator_data(RELYING_PARTY, FLAGS),
    );
    assert_matches!(check(&key, &parts), Some(Refused::CrossOrigin));
}

#[test]
fn refuses_an_answer_that_is_only_said_to_be_cross_origin() {
    let key = Key::create_p256();
    let parts = sign_parts(
        &key,
        create_client_data("webauthn.get", CHALLENGE, ORIGIN, r#","crossOrigin":true"#),
        create_authenticator_data(RELYING_PARTY, FLAGS),
    );
    assert_matches!(check(&key, &parts), Some(Refused::CrossOrigin));
}

#[test]
fn refuses_an_answer_that_only_names_a_top_origin() {
    let key = Key::create_p256();
    let parts = sign_parts(
        &key,
        create_client_data(
            "webauthn.get",
            CHALLENGE,
            ORIGIN,
            r#","topOrigin":"https://other.example""#,
        ),
        create_authenticator_data(RELYING_PARTY, FLAGS),
    );
    assert_matches!(check(&key, &parts), Some(Refused::CrossOrigin));
}

#[test]
fn refuses_a_passkey_backed_up_without_being_eligible() {
    let key = Key::create_p256();
    let parts = sign_parts(
        &key,
        create_client_data("webauthn.get", CHALLENGE, ORIGIN, ""),
        create_authenticator_data(RELYING_PARTY, FLAGS | 0x10),
    );
    assert_matches!(check(&key, &parts), Some(Refused::InconsistentBackup));
}

#[test]
fn accepts_a_synced_passkey() {
    let key = Key::create_ed25519();
    let parts = sign_parts(
        &key,
        create_client_data("webauthn.get", CHALLENGE, ORIGIN, ""),
        create_authenticator_data(RELYING_PARTY, FLAGS | 0x18),
    );
    assert_approved(&key, &parts);
}

#[test]
fn refuses_a_key_that_is_not_on_its_curve() {
    // The right header and length, and canonical, but no point: x = 1, y = 1 isn't on P-256, and
    // y = 2 isn't on Edwards25519.
    let mut point = [0; 65];
    point[0] = 0x04;
    point[32] = 1;
    point[64] = 1;
    let p256 = [P256_HEADER.as_slice(), &point].concat();
    assert_matches!(
        read_record(CREDENTIAL, -7, &p256),
        Some(InvalidRecord::NotAPoint(_))
    );
    let mut two = [0; 32];
    two[0] = 2;
    let ed25519 = [ED25519_HEADER.as_slice(), &two].concat();
    assert_matches!(
        read_record(CREDENTIAL, -8, &ed25519),
        Some(InvalidRecord::NotAPoint(_))
    );
}

#[test]
fn refuses_ed25519_keys_of_small_order_and_not_canonical() {
    let identity = [ED25519_HEADER.as_slice(), &[1], &[0; 31]].concat();
    assert_matches!(
        read_record(CREDENTIAL, -8, &identity),
        Some(InvalidRecord::UnreadableKey(Unreadable::SmallOrder))
    );
    // 2^255 - 18: y = p + 1, which ed25519-dalek alone would read as the identity.
    let mut above = [0xff; 32];
    above[0] = 0xee;
    above[31] = 0x7f;
    let not_canonical = [ED25519_HEADER.as_slice(), &above].concat();
    assert_matches!(
        read_record(CREDENTIAL, -8, &not_canonical),
        Some(InvalidRecord::UnreadableKey(Unreadable::NotCanonical))
    );
}

#[test]
fn accepts_a_p256_signature_with_a_high_s() {
    // Authenticators don't normalize S, so both providers take either half.
    let key = Key::create_p256();
    let mut parts = sign_valid(&key);
    let Key::P256(signing) = &key else {
        unreachable!()
    };
    let signed = [
        parts.authenticator_data.as_slice(),
        Sha256::digest(&parts.client_data).as_slice(),
    ]
    .concat();
    let signature: p256::ecdsa::Signature = signing.sign(&signed);
    let (r_value, s_value) = signature.split_scalars();
    let high = p256::ecdsa::Signature::from_scalars(r_value, -*s_value).expect("a valid signature");
    parts.signature = high.to_der().as_bytes().to_vec();
    assert_approved(&key, &parts);
}

#[test]
fn refuses_short_authenticator_data() {
    let key = Key::create_p256();
    let parts = sign_parts(
        &key,
        create_client_data("webauthn.get", CHALLENGE, ORIGIN, ""),
        vec![0; 36],
    );
    assert_matches!(check(&key, &parts), Some(Refused::ShortAuthenticatorData));
}

#[test]
fn refuses_another_relying_party() {
    let key = Key::create_p256();
    let parts = sign_parts(
        &key,
        create_client_data("webauthn.get", CHALLENGE, ORIGIN, ""),
        create_authenticator_data("other.example", FLAGS),
    );
    assert_matches!(check(&key, &parts), Some(Refused::OtherRelyingParty));
}

#[test]
fn refuses_an_answer_without_the_person_present() {
    let key = Key::create_p256();
    let parts = sign_parts(
        &key,
        create_client_data("webauthn.get", CHALLENGE, ORIGIN, ""),
        create_authenticator_data(RELYING_PARTY, 0x04),
    );
    assert_matches!(check(&key, &parts), Some(Refused::NotPresent));
}

#[test]
fn refuses_an_answer_without_the_person_verified() {
    let key = Key::create_p256();
    let parts = sign_parts(
        &key,
        create_client_data("webauthn.get", CHALLENGE, ORIGIN, ""),
        create_authenticator_data(RELYING_PARTY, 0x01),
    );
    assert_matches!(check(&key, &parts), Some(Refused::NotVerified));
}

#[test]
fn refuses_a_signature_that_is_not_der_as_wrong() {
    let key = Key::create_p256();
    let parts = Parts {
        signature: vec![1, 2, 3],
        ..sign_valid(&key)
    };
    assert_matches!(check(&key, &parts), Some(Refused::WrongSignature(_)));
}

#[test]
fn passes_on_the_provider_error_as_the_source() {
    let key = Key::create_p256();
    let parts = Parts {
        signature: vec![1, 2, 3],
        ..sign_valid(&key)
    };
    let refused = check(&key, &parts).expect("a refusal");
    assert!(core::error::Error::source(&refused).is_some());
}

#[test]
fn refuses_a_signature_by_another_key() {
    let key = Key::create_ed25519();
    let other = Key::Ed25519(ed25519_dalek::SigningKey::from_bytes(&[3; 32]));
    let parts = sign_valid(&other);
    assert_matches!(check(&key, &parts), Some(Refused::WrongSignature(_)));
}

#[test]
fn refuses_authenticator_data_changed_after_signing() {
    let key = Key::create_p256();
    let mut parts = sign_valid(&key);
    // Adds an extension flag the authenticator didn't sign; the rest still passes on its own.
    parts.authenticator_data[32] |= 0x40;
    assert_matches!(check(&key, &parts), Some(Refused::WrongSignature(_)));
}
