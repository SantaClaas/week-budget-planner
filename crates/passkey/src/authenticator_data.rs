//! The authenticator's data: which relying party the passkey answered for, and whether the person
//! was there and verified (step 15 to 17 of Verifying an Authentication Assertion in WebAuthn
//! Level 3, <https://www.w3.org/TR/webauthn-3/#sctn-authenticator-data>).

use sha2::{Digest as _, Sha256};

use crate::Refused;

/// The relying party ID's SHA-256, then one byte of flags and four of the signature counter.
const LENGTH: usize = 37;
/// The flag that says the person was present.
const USER_PRESENT: u8 = 0b0000_0001;
/// The flag that says the person was verified: a fingerprint, a face or the device's code.
const USER_VERIFIED: u8 = 0b0000_0100;

/// Checks that the passkey answered for the expected relying party ID, with the person present and
/// verified. The signature counter isn't read: a passkey that syncs between devices keeps it at
/// zero, and no device here could keep the last value for every other one. Extensions after the
/// counter are left alone.
pub(crate) fn check(data: &[u8], relying_party: &str) -> Result<(), Refused> {
    let (Some(hash), Some(&flags)) = (data.get(..32), data.get(32)) else {
        return Err(Refused::ShortAuthenticatorData);
    };
    if data.len() < LENGTH {
        return Err(Refused::ShortAuthenticatorData);
    }

    if hash != Sha256::digest(relying_party.as_bytes()).as_slice() {
        return Err(Refused::OtherRelyingParty);
    }

    if flags & USER_PRESENT == 0 {
        return Err(Refused::NotPresent);
    }

    if flags & USER_VERIFIED == 0 {
        return Err(Refused::NotVerified);
    }

    Ok(())
}
