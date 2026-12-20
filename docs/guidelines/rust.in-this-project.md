### The crates

The server's design is in [`docs/spec/network.md`](../spec/network.md). The workspace has three crates:

- [`crates/server/`](../../crates/server/): serves the app with its headers, and will carry the relay and the mailbox.
- [`crates/transport/`](../../crates/transport/): the browser's side of the transport, built to WebAssembly.
- [`crates/protocol/`](../../crates/protocol/): the sync protocol's messages and wire format, which the transport builds on and the server will.

The app's build doesn't depend on Rust: `pnpm build` and the app's checks run without a Rust toolchain. The Node version is pinned in [`.node-version`](../../.node-version), as [`rust-toolchain.toml`](../../rust-toolchain.toml) pins Rust. A module that grows into a folder works the way `broadcast.ts` becomes `broadcast/index.ts` in the app.

### Examples from the planner

- **`dyn` at an outside API:** the relay's [`crates/server/src/relay/admission.rs`](../../crates/server/src/relay/admission.rs) returns `Arc<dyn DynAccessControl>` because `iroh-relay` expects it, while the policy inside stays a closed enum (`Admitted`). [`crates/transport/`](../../crates/transport/) is the WebAssembly crate where binary size counts.
- **Values with rules:** a day of the week is a `DayIndex(u8)` from 0 to 6, a block's length (15 to 1440) holds a `NonZeroU16`, and the day hours' end (13 to 24) a `NonZeroU8`. A relay's address fails with `InvalidRelay`: "not an http or https URL of at most 200 characters, as URL writes it". These are the values the app gives a branded type (see [Branded types](typescript.md#branded-types) in [`docs/guidelines/typescript.md`](typescript.md)).
- **serde through the check:** the sync protocol's messages ([`crates/protocol/src/message/`](../../crates/protocol/src/message/)) work this way.
- **One source for both languages:** [`src/plan/activity/look.json`](../../src/plan/activity/look.json) holds the palette and the shapes, which [`scripts/build-look.ts`](../../scripts/build-look.ts) writes into the app's constants and [`crates/protocol/build.rs`](../../crates/protocol/build.rs) into Rust enums. The protocol's test vectors hold the layout together on both sides.
- **Errors:** the protocol's `encode` gives an `EncodeError` and its `decode` a `DecodeError`. At the edge to JavaScript, the transport's `Failure` and its `Type` are the one class it throws, and its `r#type` field reads as `failure.type` (see [Discriminated unions](typescript.md#discriminated-unions) in [`docs/guidelines/typescript.md`](typescript.md)). [`crates/transport/`](../../crates/transport/) is all edge today, every function a call or two into iroh; the sync protocol behind it gets its own enums.
- **A `Result` thrown away** fails here as `pnpm typecheck` fails on one in TypeScript (see Results in [`docs/guidelines/typescript.md`](typescript.md)).
- **`let … else`** is right for the relay's answer to a request without a protocol it speaks.
- **A parser of our own** is only for a format no type reads, like the node key's file.
- **Actors:** the relay's connections and a group's mailbox. turmoil comes in with the first networked actor; the server's skeleton has nothing for it to simulate yet. As with the merge's simulation in the app, the actors' decisions are pure.
- **`#[expect]` at an edge:** wasm-bindgen can't export a `const fn`, and the transport's futures run on the browser's one thread, so they needn't be `Send`.
- **Dates and times:** the protocol uses jiff with `std` alone, without time zone data.

### Checks here

- **The crate age:** [`scripts/check-crate-age.ts`](../../scripts/check-crate-age.ts) reads `Cargo.lock` in CI. An exception is a table in `[workspace.metadata.release-age]` in [`Cargo.toml`](../../Cargo.toml) with the crate's `name`, its exact `version`, a `reason`, who agreed to it (`approved-by`) and when (`approved-on`), and an optional `until`, the last day it holds. The dates are `"YYYY-MM-DD"` strings: `cargo metadata` hands a TOML date to tools in a private form of its own. A test checks that Cargo's wait in [`.cargo/config.toml`](../../.cargo/config.toml) is as long as pnpm's in [`pnpm-workspace.yaml`](../../pnpm-workspace.yaml).
- **`ra_ap_syntax`** is also the parser the code metrics use.
- **Mutation testing** works as StrykerJS does for the app (see Mutation testing in [`docs/guidelines/tests.md`](tests.md)), and what [`docs/guidelines/tests.md`](tests.md) says about what earns a test holds for Rust too.
- **A browser test checks what the server does for the app**: that the app reaches the full storage level when the server serves it, with service workers blocked (`pnpm test:server`, see Running it in [`crates/server/README.md`](../../crates/server/README.md)).
