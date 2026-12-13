# The transport

The browser's side of the transport: an iroh node built from the [`iroh`](https://crates.io/crates/iroh) crate (1.5.0) into a WebAssembly module of our own with wasm-bindgen, with no npm wrapper around iroh. Why iroh, and what a browser node can and can't do, is in Transport under [Phase 3](../../docs/spec/network.md#phase-3-table-service-the-server) in [`docs/spec/network.md`](../../docs/spec/network.md). How the Rust is written is in [`docs/guidelines/rust.md`](../../docs/guidelines/rust.md).

## What it does

Its node says nothing about syncing ([`src/lib.rs`](src/lib.rs), [`src/connection.rs`](src/connection.rs)):

- **`Node.spawn(secretKey, relayUrl, protocols, timeout)`** makes a node from its 32 secret bytes and waits until it has reached the relay. The node knows only that one relay and looks up no addresses: no n0 relays, no n0 DNS. Other nodes may connect to it for the `protocols` given, none for a node that only connects.
- **`node.connect(nodeId, protocol, timeout)`** connects to another node by its id, through the relay, for one protocol, and **`node.accept(timeout)`** waits for another node to connect. **`connection.remoteId`** is the other node's id, which the transport proved.
- **`connection.open(timeout)`** opens a stream, and **`connection.accept(timeout)`** waits for the other side to open one, which it does by sending; **`stream.send(bytes, timeout)`**, **`stream.finish()`** and **`stream.receive(limit, timeout)`** send and receive bytes on it; **`connection.close()`** and **`node.close()`** close.
- **Frames:** **`stream.sendFrame(bytes, timeout)`** sends bytes after their length, and **`stream.receiveFrame(limit, timeout)`** gives back the next frame's bytes whole ([`src/frame.rs`](src/frame.rs)). What arrived of a frame is kept in the stream when a deadline passes, so the next call goes on where it stopped, and waiting for the next message with a deadline never loses one.
- **Every call that waits on the network takes a deadline**, in milliseconds, since iroh waits silently when something blocks it.
- **A failure is a value**: a `Failure` with a `type` (`"timeout"`, `"unreachable"`, `"closed"`, `"invalid"`, `"newer-version"` or `"refused"`) for the app to decide on and put into words ("Can't reach the server"), and a `message` for the console ([`src/failure.rs`](src/failure.rs)).
- **Beside the node, the sync protocol's codec:** **`encodeMessage(json)`** and **`decodeMessage(bytes)`** turn a message, as the JSON the app reads and writes, into the bytes a stream carries and back ([`src/codec.rs`](src/codec.rs), from [`crates/protocol/`](../protocol/)). It lives here because it's Rust and this is the app's one WebAssembly module. A message from a newer app is `"newer-version"`, anything else that isn't a message `"invalid"`. The worker and the page take it up with the sync engine.
- **And the passkey check:** a **`PasskeyVerifier`**, made from what the browser gave at registration and the app's origin and relying party ID, whose **`verify(challenge, credential, clientData, authenticatorData, signature)`** tells whether a passkey's answer approves a change to the group's device list ([`src/passkey.rs`](src/passkey.rs), from [`crates/passkey/`](../passkey/)). The answer's parts are borrowed for the check, not copied. A record it can't read is `"invalid"`, and an answer that doesn't approve the change `"refused"`, with the check that failed in the message. The transport check runs it on a real passkey from Chromium's virtual authenticator (`?check=passkey`).

## Where it runs

**In a dedicated worker of its own** ([`src/transport/worker.ts`](../../src/transport/worker.ts)), which the page starts and calls over a `MessagePort` ([`src/transport/index.ts`](../../src/transport/index.ts)). Every call there gives back a `Result`, and the page keeps a deadline of its own a second longer than the worker's, so even a worker that stops answering ends in `"timeout"`. The calls travel through the app's broadcast service ([`src/broadcast/service.ts`](../../src/broadcast/service.ts)), the same typed proxy that carries the database's calls between tabs: the worker provides an object of methods ([`src/transport/api.ts`](../../src/transport/api.ts)) over the port, and the page consumes it with `consumeSameVersion`, since both come from one build and no method needs to answer `"newer-version"`. So when the leader tab passes the transport on to the other tabs, it can offer the same object through the same service.

- **The page holds handles, and they clean up with `await using`.** A connection's `[Symbol.asyncDispose]` disconnects, which also releases its streams, and a stream's releases it: the worker frees it, and dropping it in the module finishes what it sends, so it's still delivered, and tells the other side to stop sending. In the module itself, every class already has wasm-bindgen's `[Symbol.dispose]`, which frees it the same way.

- **Not the leader tab's main thread,** although the spec gives the leader the node's keys and the one connection. Browsers throttle timers in hidden tabs, Chrome down to once a minute after a while, and a leader tab is often hidden; the relay connection's keep-alives and the app's deadlines run on timers, and workers are throttled far less. A worker also keeps iroh's work off the thread that draws the week.
- **Beside the database's worker, not inside it:** the database worker is Turso's, and a module of its own can start, fail and stop without touching the plan's storage.
- **One tab starts it: the one that holds syncing's Web Lock** ([`src/syncing/index.ts`](../../src/syncing/index.ts)). A device has one key, and the relay knows it by one connection, so only that tab runs the transport and the sync engine; when it closes, the lock and with it syncing pass to another tab. It's a lock of its own, not the database leader's, so syncing can start, stop and fail without touching the plan's storage. The other tabs see what it merges as they see another tab's save.

## Messages on a stream

**The sync engine reads whole messages, so the framing is in the module**: one stream per connection carries the messages both ways, each a frame, and the page gets one message per call (`sendFrame`, `receiveFrame`), each giving back a `Result` like every other call. [`src/sync/link.ts`](../../src/sync/link.ts) puts the codec's bytes in the frames. A frame is read with iroh's `read_chunk`, which gives its bytes or none, into a buffer the stream keeps, so a deadline that passes in the middle of a frame loses nothing.

Web Streams in WebTransport's shape, the worker handing the page `{ readable, writable }` through `postMessage`, would let the platform's tools apply (`pipeThrough`, `pipeTo` with backpressure, `for await`). They aren't used: whether Safari transfers streams through `postMessage` is unchecked, a stream's failure is an error rather than a value, and the engine needs only whole messages.

## How it's built

**CI builds it, and nothing built is committed.** `pnpm transport` ([`scripts/build-transport.ts`](../../scripts/build-transport.ts)) compiles the crate for `wasm32-unknown-unknown` with the size profile (`[profile.transport]` in [`Cargo.toml`](../../Cargo.toml)), then wasm-bindgen writes the module and the JavaScript that loads it into `target/transport-module/`, where [`vite-plugins/transport.ts`](../../vite-plugins/transport.ts) picks them up for `pnpm build`.

- **Why not commit the module:** a 2.8 MB binary in Git with every iroh update, which a review can't read and nothing proves was built from this source.
- **`pnpm build` doesn't need Rust:** without `pnpm transport` first, the build warns, and the app's transport says `"unavailable"`. GitHub Pages builds that way, since it has no relay to reach. The server's browser test ([`.github/workflows/server.yml`](../../.github/workflows/server.yml)) builds the module first.
- **Shipping the server and the app as one container**, with the module built inside it, is the next step for production ([SantaClaas/week-budget-planner#134](https://github.com/SantaClaas/week-budget-planner/issues/134)). With that, revisit the module as a package of the pnpm workspace, whose types would be wasm-bindgen's own instead of the ones written by hand in [`src/transport/bindings.ts`](../../src/transport/bindings.ts). It only pays off once every build has Rust: until then the package would be empty wherever `pnpm build` runs without it, and the Vite plugin still has to write in the module's hash.

It needs Rust (with the `wasm32-unknown-unknown` target, which [`rust-toolchain.toml`](../../rust-toolchain.toml) installs) and wasm-bindgen-cli at the version of the `wasm-bindgen` crate in [`Cargo.lock`](../../Cargo.lock), which the script checks:

```bash
cargo install --locked wasm-bindgen-cli@0.2.130
```

```bash
pnpm transport
```

The module comes out at 2.8 MB, 786 KB with Brotli, and its JavaScript at 57 KB, 9 KB with Brotli (iroh 1.5.0 and the protocol's codec, 2026-11-29). The codec adds 41 KB with Brotli, most of it the code serde writes to read and write each message type; passing JavaScript values instead of JSON text (`serde-wasm-bindgen`) saved only 5 KB of that, not worth a new dependency. The spike's 668 KB had binaryen's `wasm-opt -Oz` on top, which isn't used yet: it would be one more tool to install and pin ([SantaClaas/week-budget-planner#135](https://github.com/SantaClaas/week-budget-planner/issues/135)).

## How it's loaded

**Only when something starts the transport, never on a normal start** (see [`docs/LOADING.md`](../../docs/LOADING.md)). `start()` starts the worker, and the worker fetches the module on its first call, **by its hash**: the plugin writes the module's SHA-384 into the code, and the worker fetches it with `fetch(url, { integrity })`, so the browser refuses bytes that aren't the ones the build made. Vite gives the module a hash in its name like any other asset, so a new build is never served from an old cache.

The database's module isn't loaded by hash: `@tursodatabase/database-wasm` fetches its own module as soon as it's imported (`fetch(new URL("./turso.wasm32-wasi.wasm", import.meta.url))` in its `dist/index-default.js`, 0.8.3), with no way to pass a hash or a response. It would take a patch of the package, which isn't cheap to keep up with its releases.

## The transport check

[`transport-check.html`](../../transport-check.html) ([`src/transport/check.ts`](../../src/transport/check.ts)) is a page of the server's test builds, served with the same headers and policy as the app. Only the build's `transport-check` mode has it (`pnpm build:transport-check`, which `pnpm test:server` runs), so the app's own build and the deployed site don't: two entries in one build share their common code as chunks of their own, which the app's page would then load at start. `pnpm dev` serves it as well. It starts the worker, connects to the server's node, and sends bytes that the node's echo protocol sends back ([`crates/server/src/node.rs`](../server/src/node.rs)), then shows `echoed` or what went wrong. "Send again" echoes once more with the same node. `?timeout=<milliseconds>` sets each step's deadline, 10 s without it; a value that isn't a whole number above zero ends the check in `invalid-timeout` rather than falling back. It closes its connection and stream with `await using`, so their dispose functions are tested in the browser.

[`sync-check.html`](../../sync-check.html) ([`src/sync/check.ts`](../../src/sync/check.ts)) is in the same mode: two devices in one page, each with a transport of its own and its rows in memory, sync the example week from one to the other through the server's relay, with the sync engine, its link, the codec and the frames, then show `synced` or what went wrong. Nothing in the app adds a device yet, so it's how the engine runs on the real module.

## Checking it

```bash
cargo clippy --locked --package week-budget-planner-transport --target wasm32-unknown-unknown -- --deny warnings
```

The native checks in [`crates/server/README.md`](../server/README.md) cover this crate too, and its unit tests run natively. The browser tests in [`e2e/transport.spec.ts`](../../e2e/transport.spec.ts) run with `pnpm test:server`, against the server: the echo from the worker under the policy, Trusted Types and cross-origin isolation, the sync check, a relay that never answers and a missing one ending in the timeout, the relay dropping and coming back, and the app's normal start asking for nothing of the transport's. Playwright can't route a worker's WebSockets, so the relay tests load the page through a small proxy in front of the server ([`e2e/relay-proxy.ts`](../../e2e/relay-proxy.ts)).
