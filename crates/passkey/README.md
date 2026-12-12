# The passkey check

Checks a passkey's answer against a challenge the verifier didn't issue itself. Any device of a group checks a change to its device list against the passkey's record the group holds, long after the change was signed, with no server and no session that issued the challenge. The challenge is a hash of the change, so the answer approves that change and nothing else (see [Self-service](../../docs/spec/self-service.md)). How its code is written is in [`docs/guidelines/rust.md`](../../docs/guidelines/rust.md).

## What it checks

The steps of [Verifying an Authentication Assertion](https://www.w3.org/TR/webauthn-3/#sctn-verifying-assertion) in WebAuthn Level 3 that apply without a session:

- the answer comes from the record's credential;
- the client data is for an assertion (`webauthn.get`), for the expected challenge, on the app's origin, and not inside another site's frame;
- the authenticator's data is for the app's relying party, with the person present and verified;
- the signature over the authenticator's data and the client data's hash matches the record's key.

It takes ES256 (ECDSA on P-256, COSE -7), which nearly every passkey uses, and EdDSA (Ed25519, COSE -8). The record keeps the key as SubjectPublicKeyInfo, which the browser's `getPublicKey()` gives at registration, so nothing here reads CBOR. The signature counter isn't checked, since synced passkeys keep it at zero.

## Why not a WebAuthn library

The signatures come from RustCrypto (`p256`, `ed25519-dalek`, `sha2`); the WebAuthn steps around them are ours. `webauthn-rs-core` draws the challenge itself and keeps it in a state only it builds, and `webauthn_rp` draws 128-bit challenges itself, too short for a hash of the change. Neither checks an answer against a challenge chosen by someone else.

## Testing it

```bash
cargo test -p week-budget-planner-passkey
```

The tests sign answers with keys made from fixed bytes, the way an authenticator does, and change one part at a time to see each check refuse it.
