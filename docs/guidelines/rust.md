---
paths:
  - "**/*.rs"
  - "**/Cargo.toml"
  - "Cargo.lock"
  - "rust-toolchain.toml"
  - "deny.toml"
  - "clippy.toml"
  - ".cargo/**"
---

<!-- Copied from @claas.dev/guidelines by `claas-dev-guidelines sync`; don't edit it here.
Change the shared text in claas.dev (packages/guidelines/guidelines/rust.md), and this project's
additions in rust.in-this-project.md beside this file. -->

# Rust

How Rust is named, split, checked and kept safe to depend on. It adds to [`principles.md`](principles.md), which always applies: much of it already cites Rust (modules and visibility, `Result` and panics, `unsafe` and its `// SAFETY:` comment, routers that nest like modules), and this file only adds what's specific to Rust.

## Why Rust

**Rust wherever it can do the job, for its type system and its strictness.** Much of what TypeScript needs its types, the lint and checks of our own for, Rust's compiler does by itself: a value with a rule is a type that can't be made without it, a `Result` thrown away doesn't compile, a `match` has to cover every case, and code the compiler can't prove safe has to say so in an `unsafe` block. JavaScript stays the better tool for apps that are mostly frontend, so such an app is TypeScript, and its server and tools are Rust.

## Layout

- **One Cargo workspace at the repository's root**, with each crate in `crates/`, named for what it is. `crates/` is a folder name Rust people and tools expect, like `docs/` (see [Modules](principles.md#modules) in [`principles.md`](principles.md)).
- **The toolchain is pinned** in `rust-toolchain.toml`, with `rustfmt` and `clippy`, so everyone and CI build with the same compiler. A new Rust release is taken by changing that file, a week after the release, like any dependency.
- **What every crate shares is set once in the workspace's `Cargo.toml`:** the edition, the lints and the dependencies' versions (`[workspace.dependencies]`). A crate takes them with `workspace = true`.
- **A frontend's build doesn't depend on Rust.** Where an app is TypeScript and its server Rust, the app's build and checks run without a Rust toolchain, and the Rust checks run as jobs of their own.

## Names

- **Rust's own conventions come first**, since they're the platform's names (see [Names](principles.md#names) in [`principles.md`](principles.md)): `snake_case` for functions, variables and modules, `UpperCamelCase` for types and traits, `SCREAMING_SNAKE_CASE` for constants. The [API guidelines](https://rust-lang.github.io/api-guidelines/naming.html) are part of that: a constructor is `new`, a getter is named for what it gets without `get_` (`base()`, `len()`), and conversions are `as_`, `to_` and `into_`. These are the places a function doesn't start with a verb.
- **Everything else from the principles holds:** no abbreviations (`request`, not `req`; `response`, not `res`; `address`, not `addr`), functions start with a verb, and booleans are questions that start with `is_`. A library's own abbreviations stay at its edge (`tokio::net::TcpListener::local_addr`).
- **A crate's name has hyphens when it's a command and underscores when it's a library.** A binary is named after its package as written, so a command-line tool reads like one: `claas-dev-lint`, as `cargo-deny` does. Code can't use a `-`, so a library is always used with underscores (a package `table-check` is `use table_check::…`); naming it `table_check` keeps `Cargo.toml` and `use` the same. crates.io treats `-` and `_` as the same name, so the choice never clashes with another crate, and Rust's API guidelines don't pick one.
- **Modules are named in the singular** and their items drop the module's noun: `header::build`, not `header::build_headers`.
- **No binding is named `kind`**: the field that tells values apart is `type`. Clippy's `disallowed-names` in `clippy.toml` refuses it. It doesn't check fields, so those are left to review. A library's own, like `std::io::Error::kind()`, is its edge.
- **A keyword is no reason to pick another name.** Where the right name is a keyword, write it as a raw identifier: `r#type`, not `kind` or `type_`. JavaScript reads such a field as `failure.type` through wasm-bindgen.

## Modules and visibility

- **A module is a file; when it grows, it gets a folder of the same name** beside it, with its submodules inside: `asset.rs` and `asset/encoding.rs`. No `mod.rs`, so a module's file is always named for it.
- **Visibility is as narrow as it can be.** Items are private by default; `pub(crate)` for what other modules of the crate use; `pub` only for the crate's own interface. Rust enforces what TypeScript can only ask for (see [Coupling](principles.md#coupling) in [`principles.md`](principles.md)), so use it.
- **A module builds its own router and exports only that**, as [Vertical first](principles.md#vertical-first) in [`principles.md`](principles.md) describes: handlers stay private, and `main` merges a few routers instead of listing every handler.
- **Declare before use** holds as in the principles, although Rust doesn't need it: types, constants and helpers first, the module's entry point last, and its `#[cfg(test)] mod test` at the very end.

## Types and dispatch

Follow [The rule of least power](principles.md#the-rule-of-least-power) in [`principles.md`](principles.md) when choosing how to represent variation: reach for the narrowest form the problem needs, in order.

- **Start with a concrete type.** When there's only one implementation today, write that type directly instead of introducing a trait or an enum for a second one that doesn't exist yet (see [Refactoring](principles.md#refactoring) in [`principles.md`](principles.md)). Don't add a `dyn Trait` just to mock a dependency in tests: the pure core takes plain values and functions instead (below), and networked edges use `turmoil`.
- **Use an `enum` for a closed set of cases.** When the workspace owns all the variants, model them as an `enum` rather than a trait object, even when values of different kinds live in the same struct, channel or `Vec`, or are chosen at runtime. Every case stays in one place, `match` checks exhaustiveness at compile time, `Clone`/`Debug`/`PartialEq` stay trivial, and `async` methods don't hit dyn-compatibility limits. When one variant is much larger than the rest, box that variant (`Box<…>`) rather than switching to `dyn Trait`; `pedantic`'s `large_enum_variant` flags it. Prefer a plain `match` over adding a procedural-macro crate such as `enum_dispatch` (see [The supply chain](#the-supply-chain)).
- **Use generics (`impl Trait` or `<T: Trait>`) for an open set chosen statically.** Traits give open extensibility without dynamic dispatch whenever each call site or struct instance fixes one concrete type (for example, a stream or a socket swapped between Tokio and `turmoil`). Generics inline across the call boundary with no vtable overhead and work with `async fn` and associated types, at the cost of monomorphization (compile time and binary size) and the type parameter appearing in signatures.
- **Use `dyn Trait` only when type erasure earns its keep:**
  - **At an outside API that requires it,** such as a library that takes an `Arc<dyn …>`, while the policy inside stays a closed enum.
  - **To mix or swap an open set at runtime,** where an enum can't name every implementation (middleware stacks, callbacks, erased or recursive futures).
  - **To bound monomorphization or signature noise,** when carrying a generic parameter through surrounding structs would complicate the code or bloat binary size (notably in WebAssembly crates) more than a vtable call costs.

  `claas-dev-lint` reports every `dyn`, since no tool can tell which of these a trait object is. One that earns its keep says which, with an expectation on the item it's in: `#[cfg_attr(claas_dev_lint, expect(claas_dev::dyn_trait, reason = "iroh-relay takes its access control as an Arc<dyn DynAccessControl>."))]`.

## Values with rules

- **A rule goes into the type, not into a comment.** A value with a rule is a newtype that checks the rule where the value is made: a day of the week is a `DayIndex(u8)` from 0 to 6, a device's key a `[u8; 32]`, not a `String` with "64 hexadecimal digits" in its doc comment. The constructor is a `TryFrom` (or `FromStr`), and the inner value stays private to the type's module, so every value of the type keeps its rule. A function of the type's own that takes one value and returns the type in an `Option` or a `Result`, like `Base::parse(text)`, is that constructor under another name, so `claas-dev-lint` fails on it, since Clippy's `should_implement_trait` only knows the trait methods' own names (see [Lints and formatting](#lints-and-formatting)).
- **Each type's check fails with an error of its own:** a [`thiserror`](https://docs.rs/thiserror) struct whose message is the rule (`InvalidRelay`: "not an http or https URL of at most 200 characters"), not one shared error carrying a description. Variants only where a caller would act differently on them.
- **serde reads through the same check:** `#[serde(try_from = "u8", into = "u8")]` on the newtype, so what's read from JSON or from the wire is refused where it breaks the rule, with the rule in the error, and nothing downstream checks it again. Where the same value is written two ways, like a key that is hexadecimal text in JSON and bytes on the wire, its `Serialize` and `Deserialize` ask `is_human_readable()`.
- **Where a rule is shared with code in another language, it holds the same in both.** Data both sides need has one source that both are generated from, such as a JSON file that a script writes into the TypeScript constants and a `build.rs` into Rust enums. A rule written as code on both sides is held together by a test, such as test vectors both sides run.
- **What's known at build time is code, not data read at run time.** A fixed list becomes an enum, written by a build script from the shared file, so the compiler knows every value and `match` checks every case. A build script, not a macro, when the list lives in a file another language reads too.
- **A number that can't be zero is marked as such with a `NonZero` type,** a version from 1 (`NonZeroU8`) as well as a value that starts higher, inside its newtype: a length from 15 to 1440 holds a `NonZeroU16`. Mark it even when nothing needs it yet: the type then says so where the range check alone wouldn't, the compiler keeps the zero out, and an `Option` of it that comes later costs nothing without anyone having to remember to switch.
- **What doesn't grow is a boxed slice:** `Box<[T]>` and `Box<str>` for a list or a text that's read once and never pushed to, which says so and drops a `Vec`'s capacity. A `Vec` or a `String` is for one being built; `into()` turns it into the box when it's done.

## Errors

- **What can fail returns a `Result`**, and its error says what went wrong as a value: an enum made with [`thiserror`](https://docs.rs/thiserror), whose variants are the outcomes a caller can act on.
- **Each operation has its own error,** with only the cases it can have: an `encode` gives an `EncodeError` and its `decode` a `DecodeError`, not one enum for the crate, so a caller matches what can happen and the compiler finds a case added to one operation. Errors are shared only where the operations really fail the same way. No `Box<dyn Error>` and no `anyhow` in a library crate; a binary's `main` may report one error type of its own.
- **At the edge to JavaScript, errors become one type.** wasm-bindgen can't export an enum with data, so what an exported function throws is one class with a `type` field, and the page tells failures apart by that field. Inside, errors stay enums per operation, and the exported functions convert them with `From` impls, so `?` does it at the edge and each impl decides the `type` in one place. A crate that is all edge, where every function is exported and is a call or two into a library, uses the one type throughout, and each function's `# Errors` names the types it can give, since its signature can't.
- **A panic is for a bug**, as a throw is for what nobody planned for in TypeScript. `unwrap()`, `expect()`, `panic!`, `todo!` and `unimplemented!` are lint errors outside tests. Where one is right, because the program can't go on and the reason is known, the line says why with `#[expect(clippy::expect_used, reason = "…")]` and `expect()` says what was expected.
- **A `Result` must be used.** `unused_must_use` is denied in the workspace's lints, so a call whose `Result`, or other `#[must_use]` value, is thrown away doesn't compile. Where throwing it away is right, `let _ = …` says so, as `void` does in TypeScript.
- **`?` takes the place of one operation per `try`**: each fallible call is its own `?`, and a `map_err` turns the error into the module's own where the meaning changes.
- **An error that only changes type is a `map_err`, not a `let … else`.** `let Ok(value) = step else { return Err(…) };` throws the error away, builds another, and makes a reader look for a second branch that isn't there; `step.map_err(…)?` says what happens. `let … else` is for an `Option`, and for a branch that does more than give back an error. Clippy has no lint against it, and its `manual_let_else` would suggest exactly that form for a `match` whose error branch ignores the error, so `clippy.toml` sets it to leave matches alone (`matches-for-let-else = "Never"`), and a `let … else` written by hand is left to review.
- **An exported function borrows what it only reads**, `&str` and `&[u8]` rather than `String` and `Vec<u8>`, in an `async fn` too: wasm-bindgen gives a shared reference there to the future, which owns the copy JavaScript passed in until it finishes. A fixed array like `[u8; 32]` doesn't cross the boundary at all.
- **Parse with the type's own `FromStr` or `TryFrom`** (`text.parse()`, `<[u8; 32]>::try_from(bytes)`) and map its error. A parser of our own is only for a format no type reads.
- **Return early.** `let … else { return … };` and a guard `if` handle the special case first, and the main path goes on unindented, as [Return early instead of `else`](principles.md#return-early-instead-of-else) in [`principles.md`](principles.md) asks. `if … { … } else { … }` as an expression that chooses between two values is the ternary's place, and is fine.

## The pure core and the edges, for async code

- **The logic is plain functions and plain state machines**: they take what happened (a request, a message, the time) and return what to do, without `async`, I/O, a clock or randomness inside. They're tested with input and expected output, with no runtime.
- **The edges are async and thin:** an axum handler or an actor reads its input, calls the core, and does what comes back. The clock and new ids are passed in, from the edge (see [A pure core, with side effects at the edges](principles.md#a-pure-core-with-side-effects-at-the-edges) in [`principles.md`](principles.md)).
- **Never hold a lock across an `.await`.** State that tasks share belongs to an actor (below), not to an `Arc<Mutex<…>>` that every task locks.

## Actors

Long-lived state with its own work, such as a server's connections or a mailbox, is an actor, as in Alice Ryhl's [Actors with Tokio](https://ryhl.io/blog/actors-with-tokio/):

- **The actor is a task that owns its state** and a receiver, and handles one message at a time in a loop. Nothing else can touch the state, so it needs no lock.
- **The handle is the only way in:** a small `Clone` struct holding the sender, with one `async` method per message. A message that needs an answer carries a `tokio::sync::oneshot::Sender` for it.
- **Channels are bounded**, so a slow actor slows its senders instead of letting memory grow.
- **It stops when the last handle is dropped:** the receiver gives `None` and the loop ends. A server's shutdown (a `tokio_util::sync::CancellationToken`, or axum's graceful shutdown) is the other way, for actors that must finish their work first.
- **The actor's decisions are its core**: the loop receives a message, calls a pure function on the state and the message, and carries out what it returns. So the actor is tested without starting it.

## Lints and formatting

- **`rustfmt` formats, with its defaults** (100 columns), and CI checks it with `cargo fmt --check`.
- **Clippy runs with `pedantic`, `nursery` and `cargo`** on top of its default groups, and CI fails on any warning (`cargo clippy --all-targets --locked -- --deny warnings`). `nursery`'s lints are still being worked on, but the pinned toolchain keeps them from changing until a new release is taken, and then their new warnings are part of taking it. Two are off, each with its reason in `Cargo.toml`: `redundant_pub_crate`, which would write `pub` for `pub(crate)` inside a private module, so that an item's reach could only be read from its parents (see [Modules and visibility](#modules-and-visibility)), and `multiple_crate_versions`, whose duplicates are dependencies' dependencies. Where a lint can't be met at an edge, the item says so with `#[expect]`: wasm-bindgen can't export a `const fn`, and futures that run on a browser's one thread needn't be `Send`.
- **`restriction` stays off as a whole,** since some of its lints contradict others (`implicit_return` and `needless_return`, `mod_module_files` and `self_named_module_files`) and many are a matter of taste. The workspace turns on the ones that check one of these rules, grouped by the rule with a comment on each group:
  - **A panic is for a bug** (see [Errors](#errors)): `unwrap_used`, `expect_used`, `panic`, `todo`, `unimplemented`, `get_unwrap`, `unwrap_in_result`, `panic_in_result_fn`, and `string_slice`, which panics in the middle of a character, as names with emoji have. `unused_result_ok` refuses an error turned into `None` with `.ok()` and dropped.
  - **A conversion says what it can lose:** `as_conversions`, so a cast that can cut a value off is a `From` or `TryFrom` instead.
  - **Names** (see [Names](#names)): `min_ident_chars`, with Clippy's list of allowed one-letter names emptied in `clippy.toml`, so `|failure|` and not `|f|`; `module_name_repetitions`; `shadow_unrelated`, so one name in a scope means one thing; and `redundant_test_prefix`.
  - **Modules and visibility** (see [Modules and visibility](#modules-and-visibility)): `mod_module_files`, which refuses `mod.rs`, `tests_outside_test_module`, and `partial_pub_fields`.
  - **Values with rules:** `non_zero_suggestions`, and `unseparated_literal_suffix`, so a suffix is grouped like the digits (`0_u32`).
  - **No shared locks** (see [Actors](#actors)): `mutex_atomic`, `mutex_integer`, `rc_mutex`, and `clone_on_ref_ptr`, so sharing an `Arc` reads as `Arc::clone(&metrics)`.
  - **The same input gives the same output**, which simulation with a seed depends on: `iter_over_hash_type`, `host_endian_bytes`, and `cfg_not_test`.
  - **Code that does something other than it reads:** `create_dir`, `filetype_is_file`, `float_cmp_const`, `infinite_loop`, `lossy_float_literal`, `mem_forget`, `mixed_read_write_in_expression`, `suspicious_xor_used_as_pow`.
  - **Output and exits:** `dbg_macro`, `print_stdout` and `print_stderr` (logs go through `tracing`), and `exit`, which skips the destructors that returning from `main` runs. A command-line tool whose output is its job says so with `#[expect]` where it prints.
  - **Exceptions and `unsafe`:** `allow_attributes` and `allow_attributes_without_reason` (below), and `undocumented_unsafe_blocks`, `unnecessary_safety_comment`, `unnecessary_safety_doc` and `multiple_unsafe_ops_per_block`.

  A `restriction` lint that checks none of these rules stays off, such as `missing_docs_in_private_items` (doc comments say what the name doesn't), `question_mark_used` and `implicit_return` (idiomatic Rust), `arbitrary_source_item_ordering` (declare before use orders a file, not the alphabet), and `renamed_function_params` (a trait's `f` is an abbreviation).
- **rustc's `unreachable_pub` runs**, so `pub` stays on a crate's interface and everything else is `pub(crate)` or narrower. Cargo's own lints run too: `unused_dependencies` fails on a dependency no code uses.
- **Long numbers are grouped with `_`:** in threes from five digits (`10_000`), hexadecimal in fours (`0x811c_9dc5`), and four digits as they are. Clippy's `unreadable_literal` asks for separators only from six digits and accepts both forms below that, so five digits are left to review; `inconsistent_digit_grouping` catches groups of different lengths.
- **`claas-dev-lint` checks what Clippy can't** ([`crates/lint/`](https://github.com/SantaClaas/claas.dev/tree/main/crates/lint) in claas.dev). It reads every Rust file with `ra_ap_syntax` for rules Clippy has no lint for, and each `Cargo.toml` against the shared lint levels: a missing lint fails, and so does one set weaker, unless the project says why in its Cargo metadata, as `[workspace.metadata.claas-dev-lint.weaker-lints.<tool>]` with `<lint> = { reason = "…" }`. A project may add lints or make one stricter. CI installs the tool at a commit of claas.dev and runs it after Clippy. Its exception for a Rust rule is written like rustc's, inside a `cfg_attr` whose condition nothing sets, since stable Rust can't name another tool's lint in `#[expect]` yet: `#[cfg_attr(claas_dev_lint, expect(claas_dev::conversion, reason = "A constant calls it."))]`. It needs a reason, and fails once the rule finds nothing there.
- **An exception is `#[expect(lint, reason = "…")]` on the item it applies to**, never `#[allow]`: `expect` warns once the exception isn't needed anymore, as oxlint does for a disable that no longer disables anything, and the reason is required.
- **No `unsafe`** where it isn't needed: such a crate forbids it (`unsafe_code = "forbid"`). A crate that needs it, such as one for the browser, allows it where it's needed, and every block gets a `// SAFETY:` comment saying why it's sound, which `undocumented_unsafe_blocks` checks.
- **Doc comments** (`///`) say what the name and the type don't, and a public function that returns a `Result` says when it fails under `# Errors`, which `pedantic` asks for.

## The supply chain

As strict as the npm settings are:

- **Exact versions.** Every dependency is written with `=` in `[workspace.dependencies]` (`axum = "=0.8.9"`), and `Cargo.lock` is committed, so the versions that were tested are the ones that build. CI builds with `--locked`, which fails when the lockfile would change.
- **New releases wait a week**, so a broken or compromised one has time to be found and pulled, as pnpm's `minimumReleaseAge` makes npm packages wait. Since Rust 1.100, Cargo does this itself: `registry.global-min-publish-age = "7 days"` in `.cargo/config.toml` makes the resolver skip younger versions when it picks one, by the publish time in the crates.io index.
- **The lockfile is checked against the same age.** Cargo keeps a version that's already in `Cargo.lock`, however young (`resolver.incompatible-publish-age`), where pnpm checks its lockfile on every install. So a check in CI reads every crate in `Cargo.lock`, looks up when that version was published, and fails on one younger than Cargo's setting. An exception names the crate's exact version, a reason, who agreed to it and when, and the check fails on one that isn't needed any more. Taking a young version on purpose means setting the age to `"0"` for that one `cargo update` (`CARGO_REGISTRY_GLOBAL_MIN_PUBLISH_AGE=0`) and adding its exception. Dependabot proposes updates with the same week's cooldown, so its pull requests pass both.
- **[cargo-deny](https://github.com/EmbarkStudios/cargo-deny) checks the rest** (`deny.toml`): no crate with a security advisory in the RustSec database, only licenses on the list, crates only from crates.io (no git dependencies, no other registries), and no wildcard versions. An exception that isn't needed any more fails the check too, an ignored advisory no crate has or an allowed license no crate uses, so the lists stay what the tree needs.
- **Dates and times are [jiff](https://docs.rs/jiff)'s**, unless there's a better reason for another crate. It's modelled on Temporal, so a time reads and writes the same in Rust and in TypeScript, and it saves keeping calendar arithmetic of our own. Take only the features in use.
- **Build scripts and procedural macros run code at build time**, as install scripts do for npm, and Cargo can't turn them off. So a new dependency's tree is read before it's added: what it pulls in, and which of those have a `build.rs` or are procedural macros. A crate the workspace already has, or the standard library, adds none of that, which counts in its favour; whether to take a new one at all is weighed as [Dependencies](principles.md#dependencies) in [`principles.md`](principles.md) asks, and its reason goes beside it in `Cargo.toml`.

## Tests

- **Unit tests sit in the module they test**, in a `#[cfg(test)] mod test` at its end, and test the pure core with input and expected output.
- **A handler is tested through its router** with `tower::ServiceExt::oneshot`, which sends a request to the service without a socket: status, headers and body, with no network and no port.
- **`unwrap()` and `expect()` are fine in tests**, where a panic is a failed test. The workspace's `clippy.toml` allows them there.
- **Deterministic simulation, for code with a network:** [turmoil](https://github.com/tokio-rs/turmoil) (from the Tokio project) runs several hosts in one process, on a simulated network and clock it controls, with a seed, so a run that fails replays exactly. It's chosen over [madsim](https://github.com/madsim-rs/madsim), which replaces Tokio itself and needs patched dependencies, because turmoil works with the real Tokio and only swaps the network types the code uses. As the actors' decisions are pure, most tests need no simulation at all.
- **Mutation testing** with [cargo-mutants](https://mutants.rs/): run by hand over the pure core, its survivors read, not counted.

## In this project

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
