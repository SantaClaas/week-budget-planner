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

## The cryptography, swappable

The record reads the browser's `SubjectPublicKeyInfo` once, with RustCrypto's `spki` and the object identifiers from `const-oid`, into the raw key as a fixed-length array ([`src/key.rs`](src/key.rs)): a 65-byte uncompressed point for P-256 ([`src/key/p256.rs`](src/key/p256.rs)), 32 bytes for Ed25519 ([`src/key/ed25519.rs`](src/key/ed25519.rs)). Ed25519's checks on the bytes stay ours, the field prime and the list of points of small order, so that every provider refuses the same keys: ed25519-dalek reads an encoding above the prime, and graviola isn't strict about small order. The cryptography sits behind a seam, the `Provider` trait in [`src/provider.rs`](src/provider.rs): make its own key from those bytes (its key type implements `TryFrom<key::Public>`), check a signature with it, and hash with SHA-256. So no provider reads DER. `Record` and `verify` take the provider as a type parameter, `RustCrypto` by default.

**Errors are passed on, not swallowed.** A provider returns its library's own error, and the check's errors carry it as their source: `InvalidRecord::NotAPoint` when the bytes are no point of the curve, `Refused::WrongSignature` when the signature isn't one or doesn't match. The key's parsing says which part was wrong (`key::Unreadable`), and unreadable client data carries serde's or base64's error. The caller decides what to make of them; the app's WebAssembly module writes the whole chain into the failure's message.

- **`RustCrypto`** (`p256`, `ed25519-dalek`, `sha2`) is pure Rust, so it builds for the browser's WebAssembly module, and it's the one the app uses.
- **`Graviola`**, with the `graviola` feature, is [graviola](https://github.com/ctz/graviola), whose curve arithmetic is formally verified assembly from s2n-bignum. Its signatures build only on `x86_64` and `aarch64`, so it can't run in the browser; it's there for native builds such as the server.
- **The tests run every answer through both**, where graviola is built, and fail if they disagree. CI tests with `--all-features`, so the cross-check always runs there.

Another library joins by implementing `Provider` in a module of its own, behind a feature of its own.

## Testing it

```bash
cargo test -p week-budget-planner-passkey --features graviola
```

The tests sign answers with keys made from fixed bytes, the way an authenticator does, and change one part at a time to see each check refuse it.
