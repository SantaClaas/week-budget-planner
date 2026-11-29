# The protocol

The sync protocol's messages and their wire format, shared by every side that speaks it: the browser's transport module today ([`crates/transport/`](../transport/)), and the server and a native app later. Why postcard, and why stamps go in a table, is in [The envelope](../../docs/spec/sync.md#the-envelope) in [`docs/spec/sync.md`](../../docs/spec/sync.md), which also lists the layout field by field. The messages themselves are in [The messages](../../docs/spec/self-service.md#the-messages) in [`docs/spec/self-service.md`](../../docs/spec/self-service.md).

## What it does

- **`encode(json)`** gives a message's bytes, from the JSON text the app writes: the shape [`src/sync/message.ts`](../../src/sync/message.ts) parses, field for field ([`src/message.rs`](src/message.rs)).
- **`decode(bytes)`** gives the JSON back, from all of the bytes. The app then checks every value strictly, as it does every change it receives, so a value of the right type but out of the app's range, such as day 7, passes here and is refused there. What the app couldn't have written in any type, such as a stamp that isn't one, is refused here already.
- **The layout** is postcard's 1.0 wire format ([`src/wire.rs`](src/wire.rs)). A change starts with a table of the node ids and the stamps it uses, and each register refers to its stamp by its place in it. Keys and group ids are raw bytes. A `Hello` starts with the protocol's version and a `Rows` with its change's format version, so a message from a newer app is refused as `NewerVersion` before anything in its layout is read.
- **A failure is a value:** an [`Error`](src/lib.rs) per outcome. The transport turns them into its `Failure`, with `"newer-version"` for a newer app and `"invalid"` for the rest.

## The test vectors

[`test-vectors.json`](test-vectors.json) holds messages with their exact bytes, and bytes that must be refused, each with why. The crate's tests encode and decode every vector, and the app's tests ([`src/sync/message.test.ts`](../../src/sync/message.test.ts)) check that each message is one the app accepts unchanged. Every implementation of the protocol checks against the same file.

The file is written by the tests themselves, from the messages in [`src/wire.rs`](src/wire.rs), and only when asked. After a deliberate change of the layout, which also means a new format or protocol version (see [The envelope](../../docs/spec/sync.md#the-envelope)):

```bash
UPDATE_TEST_VECTORS=1 cargo test --locked -p week-budget-planner-protocol
```

Otherwise a test fails when what the encoder writes and the file differ.

## Checking it

```bash
cargo test --locked -p week-budget-planner-protocol
```

The native checks in [`crates/server/README.md`](../server/README.md) cover this crate too.
