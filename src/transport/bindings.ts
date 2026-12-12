/**
 * The part of the transport's WebAssembly module (crates/transport) the worker uses, as
 * `virtual:transport` gives it (vite-plugins/transport.ts). wasm-bindgen writes types of its own,
 * but only a build with Rust has them, and the app's checks run without Rust, so these describe the
 * same API by hand. The browser test for the transport runs the real module against them.
 */

/** What type of failure: `Type` in crates/transport/src/failure.rs. */
export type FailureType =
  | "timeout"
  | "unreachable"
  | "closed"
  | "invalid"
  | "newer-version"
  | "refused";

/** What the module throws when a call fails: `Failure` in crates/transport/src/failure.rs. */
interface Failure {
  readonly type: FailureType;
  /** For the console, not for people. */
  readonly message: string;
}

/** Every method's `timeout` is a deadline in milliseconds. */
export interface Stream {
  send(bytes: Uint8Array, timeout: number): Promise<void>;
  finish(): void;
  /** The next bytes, at most `limit`, or undefined once the other side finished. */
  receive(limit: number, timeout: number): Promise<Uint8Array | undefined>;
  /** Sends the bytes as one frame: their length, then the bytes (crates/transport/src/frame.rs). */
  sendFrame(bytes: Uint8Array, timeout: number): Promise<void>;
  /** The next frame's bytes, at most `limit`, or undefined once the other side finished. */
  receiveFrame(limit: number, timeout: number): Promise<Uint8Array | undefined>;
  /** Releases the stream's memory in the module. */
  free(): void;
}

export interface Connection {
  /** The other node's id, which the transport proved. */
  readonly remoteId: string;
  open(timeout: number): Promise<Stream>;
  /** Waits for the other side to open a stream. */
  accept(timeout: number): Promise<Stream>;
  close(): void;
  free(): void;
}

export interface Node {
  readonly id: string;
  connect(nodeId: string, protocol: string, timeout: number): Promise<Connection>;
  /** Waits for another node to connect, for a protocol the node was spawned with. */
  accept(timeout: number): Promise<Connection>;
  close(): Promise<void>;
  free(): void;
}

/** A passkey's record or answer in the module, freed once checked. */
interface PasskeyPart {
  free(): void;
}

export type Bindings = {
  /** The module's URL, with a hash of its content in its name. */
  url: string;
  /** The module's SHA-384, for `fetch` with `integrity`. */
  integrity: string;
  /** Instantiates the module from a response: wasm-bindgen's default export. */
  initialize(options: { module_or_path: Promise<Response> }): Promise<unknown>;
  Failure: abstract new (...parameters: never[]) => Failure;
  Node: {
    spawn(
      secretKey: Uint8Array,
      relayUrl: string,
      protocols: string[],
      timeout: number,
    ): Promise<Node>;
  };
  /** A sync message's bytes, from its JSON (crates/transport/src/codec.rs). */
  encodeMessage(message: string): Uint8Array;
  /** A sync message's JSON, from all of its bytes, for the app to check strictly. */
  decodeMessage(bytes: Uint8Array): string;
  /** A passkey's record: throws "invalid" for an empty id or a key the check doesn't take. */
  PasskeyRecord: new (id: Uint8Array, algorithm: number, publicKey: Uint8Array) => PasskeyPart;
  PasskeyAnswer: new (
    credential: Uint8Array,
    clientData: Uint8Array,
    authenticatorData: Uint8Array,
    signature: Uint8Array,
  ) => PasskeyPart;
  /**
   * Checks a passkey's answer against its record and what it must be for, and throws "refused" with
   * the first check that failed (crates/transport/src/passkey.rs).
   */
  verifyPasskey(
    record: PasskeyPart,
    challenge: Uint8Array,
    origin: string,
    relyingParty: string,
    answer: PasskeyPart,
  ): void;
};
