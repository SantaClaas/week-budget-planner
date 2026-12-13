/**
 * Runs the transport's WebAssembly module (crates/transport) in a worker of its own, beside the
 * database's (see Where it runs in crates/transport/README.md). The page that starts it sends a
 * port, and the worker provides its methods (./api.ts) over it through the broadcast service.
 *
 * The module is fetched only on the first call, by its hash, so the browser refuses bytes that
 * aren't the ones the build made.
 */
import { bindings } from "virtual:transport";

import { provide } from "../broadcast/service.ts";
import type { Result } from "../result.ts";
import { SCOPE, type Problem, type TransportApi } from "./api.ts";
import type { Bindings, Connection, Node, Stream } from "./bindings.ts";

let loading: Promise<Result<Bindings, "unavailable">> | undefined;
let node: Node | undefined;
const connections = new Map<number, Connection>();
/** Each stream, with the connection it's on, so disconnecting releases it too. */
const streams = new Map<number, { stream: Stream; connection: number }>();
let lastHandle = 0;

async function instantiate(loaded: Bindings): Promise<Result<Bindings, "unavailable">> {
  try {
    await loaded.initialize({
      module_or_path: fetch(loaded.url, { integrity: loaded.integrity }),
    });
  } catch (error) {
    console.warn("[transport] the module didn't load", error);
    return "unavailable";
  }

  return loaded;
}

function load(): Promise<Result<Bindings, "unavailable">> {
  if (bindings === undefined) return Promise.resolve("unavailable");

  loading ??= instantiate(bindings);
  return loading;
}

/** A failure the module threw, as its type. Anything else is a mistake, and is thrown on. */
function readFailure(loaded: Bindings, error: unknown): Problem {
  if (!(error instanceof loaded.Failure)) throw error;

  console.debug("[transport]", error.type, error.message);
  return error.type;
}

/** Runs one call into the module, with its failure as a value. */
async function runStep<Value>(step: () => Value | Promise<Value>): Promise<Result<Value, Problem>> {
  const loaded = await load();
  if (loaded === "unavailable") return loaded;

  let value: Value;
  try {
    value = await step();
  } catch (error) {
    return readFailure(loaded, error);
  }

  return value;
}

function keep<Value>(handles: Map<number, Value>, value: Value): number {
  lastHandle += 1;
  handles.set(lastHandle, value);
  return lastHandle;
}

/** An object of the module, which lives until it's freed. */
type Freeable = { free(): void };

/** The module's objects that a call is using, with how many calls. */
const inUse = new Map<Freeable, number>();
/** Objects let go of while a call used them, freed when the last such call ends. */
const toFree = new Set<Freeable>();

/**
 * Frees an object in the module, or, while a call is using it, once that call ends: freeing it
 * under a call that waits would pull it from under the module ("attempted to take ownership of
 * Rust value while it was borrowed").
 */
function freeWhenUnused(object: Freeable): void {
  if (inUse.has(object)) {
    toFree.add(object);
    return;
  }

  object.free();
}

/** Ends one call's use of an object, and frees it if it was let go of meanwhile. */
function endUse(object: Freeable): void {
  const count = (inUse.get(object) ?? 1) - 1;
  if (count > 0) {
    inUse.set(object, count);
    return;
  }

  inUse.delete(object);
  if (toFree.delete(object)) object.free();
}

/**
 * Runs one call on an object of the module, which isn't freed until the call ends. A promise's
 * `finally`, not a `using`: the worker loads no polyfill for the disposal symbols.
 */
function runOn<Value>(
  object: Freeable,
  step: () => Value | Promise<Value>,
): Promise<Result<Value, Problem>> {
  inUse.set(object, (inUse.get(object) ?? 0) + 1);
  return runStep(step).finally(() => {
    endUse(object);
  });
}

const spawn: TransportApi["spawn"] = async (secretKey, relayUrl, protocols, timeout) => {
  const loaded = await load();
  if (loaded === "unavailable") return loaded;

  const spawned = await runStep(() =>
    loaded.Node.spawn(secretKey, relayUrl, [...protocols], timeout),
  );
  if (typeof spawned === "string") return spawned;

  node = spawned;
  return { nodeId: spawned.id };
};

const connect: TransportApi["connect"] = async (nodeId, protocol, timeout) => {
  const current = node;
  if (current === undefined) return "closed";

  const connection = await runStep(() => current.connect(nodeId, protocol, timeout));
  if (typeof connection === "string") return connection;

  return { connection: keep(connections, connection) };
};

const accept: TransportApi["accept"] = async (timeout) => {
  const current = node;
  if (current === undefined) return "closed";

  const connection = await runStep(() => current.accept(timeout));
  if (typeof connection === "string") return connection;

  return { connection: keep(connections, connection), nodeId: connection.remoteId };
};

/**
 * Opens a stream on a connection, or waits for the other side to open one, and keeps it.
 *
 * @param step - Opens or accepts the stream on the connection.
 */
async function keepStream(
  handle: number,
  step: (connection: Connection) => Promise<Stream>,
): Promise<Result<{ stream: number }, Problem>> {
  const connection = connections.get(handle);
  if (connection === undefined) return "closed";

  const stream = await runOn(connection, () => step(connection));
  if (typeof stream === "string") return stream;

  return { stream: keep(streams, { stream, connection: handle }) };
}

const open: TransportApi["open"] = ({ connection }, timeout) =>
  keepStream(connection, (opened) => opened.open(timeout));

const acceptStream: TransportApi["acceptStream"] = ({ connection }, timeout) =>
  keepStream(connection, (opened) => opened.accept(timeout));

const send: TransportApi["send"] = async ({ stream: handle }, bytes, timeout) => {
  const stream = streams.get(handle)?.stream;
  if (stream === undefined) return "closed";

  const sent = await runOn(stream, () => stream.send(bytes, timeout));
  return sent ?? "sent";
};

const finish: TransportApi["finish"] = async ({ stream: handle }) => {
  const stream = streams.get(handle)?.stream;
  if (stream === undefined) return "closed";

  const finished = await runOn(stream, () => {
    stream.finish();
  });
  return finished ?? "finished";
};

const receive: TransportApi["receive"] = async ({ stream: handle }, limit, timeout) => {
  const stream = streams.get(handle)?.stream;
  if (stream === undefined) return "closed";

  const bytes = await runOn(stream, () => stream.receive(limit, timeout));
  return bytes ?? null;
};

const sendFrame: TransportApi["sendFrame"] = async ({ stream: handle }, bytes, timeout) => {
  const stream = streams.get(handle)?.stream;
  if (stream === undefined) return "closed";

  const sent = await runOn(stream, () => stream.sendFrame(bytes, timeout));
  return sent ?? "sent";
};

const receiveFrame: TransportApi["receiveFrame"] = async ({ stream: handle }, limit, timeout) => {
  const stream = streams.get(handle)?.stream;
  if (stream === undefined) return "closed";

  const bytes = await runOn(stream, () => stream.receiveFrame(limit, timeout));
  return bytes ?? null;
};

/**
 * Frees a stream in the module. Dropping it there finishes what it sends, so what was sent is still
 * delivered, and tells the other side to stop sending.
 */
function freeStream(handle: number): void {
  const stream = streams.get(handle)?.stream;
  streams.delete(handle);
  if (stream !== undefined) freeWhenUnused(stream);
}

const release: TransportApi["release"] = ({ stream: handle }) => {
  freeStream(handle);
  return Promise.resolve("released");
};

const disconnect: TransportApi["disconnect"] = ({ connection: handle }) => {
  for (const [stream, { connection }] of streams) {
    if (connection === handle) freeStream(stream);
  }

  // Closing first ends the calls still waiting on the connection and its streams, so they let go.
  const connection = connections.get(handle);
  connections.delete(handle);
  connection?.close();
  if (connection !== undefined) freeWhenUnused(connection);

  return Promise.resolve("disconnected");
};

const stop: TransportApi["stop"] = async () => {
  for (const handle of streams.keys()) freeStream(handle);

  for (const connection of connections.values()) {
    connection.close();
    freeWhenUnused(connection);
  }

  connections.clear();
  await node?.close();
  node?.free();
  node = undefined;
  return "stopped";
};

const encodeMessage: TransportApi["encodeMessage"] = async (message) => {
  const loaded = await load();
  if (loaded === "unavailable") return loaded;

  return runStep(() => loaded.encodeMessage(message));
};

const decodeMessage: TransportApi["decodeMessage"] = async (bytes) => {
  const loaded = await load();
  if (loaded === "unavailable") return loaded;

  return runStep(() => loaded.decodeMessage(bytes));
};

const verifyPasskey: TransportApi["verifyPasskey"] = async (record, expected, answer) => {
  const loaded = await load();
  if (loaded === "unavailable") return loaded;

  const verifier = await runStep(
    () =>
      new loaded.PasskeyVerifier(
        record.id,
        record.algorithm,
        record.publicKey,
        expected.origin,
        expected.relyingParty,
      ),
  );
  if (typeof verifier === "string") return verifier;

  // The answer's parts are borrowed for the check, so the verifier is the one object to free.
  return runStep(() => {
    verifier.verify(
      expected.challenge,
      answer.credential,
      answer.clientData,
      answer.authenticatorData,
      answer.signature,
    );
    return "verified" as const;
  }).finally(() => {
    verifier.free();
  });
};

const api: TransportApi = {
  spawn,
  connect,
  accept,
  open,
  acceptStream,
  send,
  sendFrame,
  finish,
  receive,
  receiveFrame,
  release,
  disconnect,
  stop,
  encodeMessage,
  decodeMessage,
  verifyPasskey,
};

addEventListener(
  "message",
  (event: MessageEvent<unknown>) => {
    const [port] = event.ports;
    if (port === undefined) return;

    // It serves for as long as the worker runs, so the function that stops serving isn't needed. It
    // listens before the port starts delivering.
    void provide(port, SCOPE, api);
    port.start();
  },
  { once: true },
);
