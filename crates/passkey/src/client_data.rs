//! The client data the browser signs with the authenticator's data: what the answer is for, which
//! challenge and which page asked (step 10 to 14 of Verifying an Authentication Assertion in
//! WebAuthn Level 3, <https://www.w3.org/TR/webauthn-3/#sctn-verifying-assertion>).

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::Deserialize;

use crate::{Expected, Refused};

/// The client data's fields the check reads. Others, which browsers may add, are ignored, as
/// WebAuthn asks.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClientData {
    r#type: String,
    challenge: String,
    origin: String,
    #[serde(default)]
    cross_origin: bool,
    top_origin: Option<String>,
}

/// Checks that the client data is a `webauthn.get` for the expected challenge, from the app's own
/// page, not from inside another site's frame.
pub(crate) fn check(json: &[u8], expected: &Expected<'_>) -> Result<(), Refused> {
    let data: ClientData =
        serde_json::from_slice(json).map_err(|_| Refused::UnreadableClientData)?;
    if data.r#type != "webauthn.get" {
        return Err(Refused::NotAnAssertion);
    }

    let challenge = URL_SAFE_NO_PAD
        .decode(data.challenge.as_bytes())
        .map_err(|_| Refused::OtherChallenge)?;
    if challenge != expected.challenge {
        return Err(Refused::OtherChallenge);
    }

    if data.origin != expected.origin {
        return Err(Refused::OtherOrigin);
    }

    if data.cross_origin || data.top_origin.is_some() {
        return Err(Refused::CrossOrigin);
    }

    Ok(())
}
