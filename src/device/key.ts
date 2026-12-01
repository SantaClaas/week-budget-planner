/**
 * The device's key: the secret half of its node's key on the transport, which makes its id there
 * (see Keys in docs/spec/identity.md). It's made the first time syncing is turned on, and kept in
 * IndexedDB rather than in the SQLite database, so an export never holds it and an import never
 * brings one. Where it's kept it's wrapped: encrypted with a storage key that the browser keeps as
 * one the page can use and not read, so a copy of the stored bytes alone is useless.
 *
 * The wrapping is the Web Crypto API's, as the browser's cryptography is (see Keys in
 * docs/spec/identity.md), and could only be: only the browser can hold a key that can't be read.
 */
import * as indexedDatabase from "../indexed-database.ts";
import type { Result } from "../result.ts";

/** The device's secret key: 32 bytes, which any value of makes a valid Ed25519 key for iroh. */
export type NodeSecret = Uint8Array<ArrayBuffer>;

/** What can stop the key from being read or kept. */
export type KeyProblem =
  /** This browser offers no IndexedDB here, as some private windows don't. */
  | "unavailable"
  /** A key is stored, and can't be unwrapped: its storage key or its bytes changed. */
  | "unreadable";

/** The database the keys are kept in, apart from the plan's. */
const DATABASE_NAME = "week-budget-planner-keys";
const DATABASE_VERSION = 1;
const STORE_NAME = "keys";
/** The record of the storage key, a `CryptoKey` that can't be extracted. */
const STORAGE_KEY = "storage";
/** The record of the node's secret key, wrapped. */
const NODE_KEY = "node";

const SECRET_LENGTH = 32;
/** AES-GCM's initialization vector: 96 bits, a new random one for each key wrapped. */
const INITIALIZATION_VECTOR_LENGTH = 12;
/**
 * Bound into the wrapping, so wrapped bytes only unwrap as what they were wrapped as: another
 * record's bytes put in this one's place don't.
 */
const PURPOSE = new TextEncoder().encode("week-budget-planner node key 1");

/** The node's key as it's stored: its wrapped bytes, and the vector they were wrapped with. */
type Wrapped = { initializationVector: Uint8Array<ArrayBuffer>; ciphertext: ArrayBuffer };

const isWrapped = (value: unknown): value is Wrapped =>
  typeof value === "object" &&
  value !== null &&
  "initializationVector" in value &&
  value.initializationVector instanceof Uint8Array &&
  "ciphertext" in value &&
  value.ciphertext instanceof ArrayBuffer;

/** Opens the keys' database, making its store the first time. */
const openDatabase = (): ReturnType<typeof indexedDatabase.open> =>
  indexedDatabase.open(DATABASE_NAME, DATABASE_VERSION, (database) => {
    database.createObjectStore(STORE_NAME);
  });

/** The storage key and the wrapped node key as stored, either of them undefined when it isn't. */
async function readRecords(
  read: (keys: readonly string[]) => Promise<unknown[]>,
): Promise<{ storageKey: unknown; wrapped: unknown }> {
  const [storageKey, wrapped] = await read([STORAGE_KEY, NODE_KEY]);
  return { storageKey, wrapped };
}

/** Unwraps the node's key, or "unreadable" when the records aren't a key this storage key wrapped. */
async function unwrap(
  storageKey: unknown,
  wrapped: unknown,
): Promise<Result<NodeSecret, "unreadable">> {
  if (!(storageKey instanceof CryptoKey) || !isWrapped(wrapped)) return "unreadable";

  let secret: ArrayBuffer;
  try {
    secret = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: wrapped.initializationVector, additionalData: PURPOSE },
      storageKey,
      wrapped.ciphertext,
    );
  } catch {
    return "unreadable";
  }

  return secret.byteLength === SECRET_LENGTH ? new Uint8Array(secret) : "unreadable";
}

/** A new node key, and a new storage key that wraps it. */
async function makeKeys(): Promise<{ storageKey: CryptoKey; wrapped: Wrapped }> {
  const storageKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  const secret = crypto.getRandomValues(new Uint8Array(SECRET_LENGTH));
  const initializationVector = crypto.getRandomValues(new Uint8Array(INITIALIZATION_VECTOR_LENGTH));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: initializationVector, additionalData: PURPOSE },
    storageKey,
    secret,
  );
  return { storageKey, wrapped: { initializationVector, ciphertext } };
}

/**
 * Keeps the new keys, unless another tab kept its own first: in one transaction, which IndexedDB
 * runs after every other on the store, so of two tabs turning syncing on at once, both end up with
 * the same key.
 *
 * @returns The records that are kept now: the new ones, or the ones that were there.
 */
async function keepFirst(
  database: indexedDatabase.Database,
  made: { storageKey: CryptoKey; wrapped: Wrapped },
): Promise<{ storageKey: unknown; wrapped: unknown }> {
  using writing = database.startWriting(STORE_NAME);
  const kept = await readRecords((keys) => Promise.all(keys.map((key) => writing.store.get(key))));
  // Either record kept means a key was made here: one that's partly gone stays "unreadable", and
  // never quietly becomes a new device.
  if (kept.storageKey !== undefined || kept.wrapped !== undefined) return kept;

  await writing.store.put(STORAGE_KEY, made.storageKey);
  await writing.store.put(NODE_KEY, made.wrapped);
  await writing.commit();
  return made;
}

/**
 * The device's key, when syncing was turned on here: undefined before that, so a device that
 * doesn't sync reads nothing more than this.
 */
export async function load(): Promise<Result<NodeSecret | undefined, KeyProblem>> {
  const opened = await openDatabase();
  if (opened === "unavailable") return opened;

  let records: Awaited<ReturnType<typeof readRecords>>;
  {
    // Closed before the Web Crypto call below, which no transaction may wait for.
    using database = opened;
    records = await readRecords((keys) => database.read(STORE_NAME, keys));
  }

  const { storageKey, wrapped } = records;
  if (storageKey === undefined && wrapped === undefined) return undefined;

  return unwrap(storageKey, wrapped);
}

/**
 * The device's key, made now if syncing was never turned on here. A key that's stored and can't be
 * unwrapped stays "unreadable": the device keeps its id until the person chooses to `remove` it
 * and join again as a new device.
 */
export async function create(): Promise<Result<NodeSecret, KeyProblem>> {
  const opened = await openDatabase();
  if (opened === "unavailable") return opened;

  using database = opened;
  // The keys are made before the transaction: one that waits for anything but its own requests
  // commits by itself.
  const made = await makeKeys();
  const kept = await keepFirst(database, made);
  return await unwrap(kept.storageKey, kept.wrapped);
}

/** Deletes the device's keys, as clearing the browser's data does: the device is new afterwards. */
export async function remove(): Promise<Result<"removed", "unavailable">> {
  const opened = await openDatabase();
  if (opened === "unavailable") return opened;

  using database = opened;
  using writing = database.startWriting(STORE_NAME);
  await writing.store.clear();
  await writing.commit();
  return "removed";
}
