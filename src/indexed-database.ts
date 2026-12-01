/**
 * IndexedDB with promises and `using`: a database opened with `using` closes when its scope ends,
 * a read is one call whose transaction has ended when it returns, and a transaction that writes is
 * a disposable that aborts unless it was committed, as `startTransaction` in
 * src/database/connection.ts does for SQLite. So the work in between reads as a plain sequence, and
 * every way out of it, a thrown mistake included, closes and rolls back.
 *
 * Our own rather than a library such as `idb`: what the app needs is these few lines, and `idb`
 * wraps every request type and cursor in a proxy, without `using`.
 *
 * Inside a `using` scope, return a request's result with `return await`, not its promise: the
 * scope ends, and disposes the transaction, as soon as the function returns, which would abort a
 * request still running. The lint's `return-await` asks for it.
 *
 * A transaction stays open only while it has requests running: awaiting a request is fine, since
 * its promise settles inside IndexedDB's event, but awaiting anything else (a fetch, Web Crypto)
 * lets it commit by itself, after which its requests fail. Do that work before the transaction.
 */
import type { Result } from "./result.ts";

/** A request's result, or its error as a rejection. */
function waitFor<Value>(request: IDBRequest<Value>): Promise<Value> {
  const { promise, resolve, reject } = Promise.withResolvers<Value>();
  request.addEventListener("success", () => {
    resolve(request.result);
  });
  request.addEventListener("error", () => {
    reject(request.error ?? new Error("An IndexedDB request failed."));
  });
  return promise;
}

/** One object store in a transaction that writes, its requests as promises. */
type Store = {
  /** The value under `key`, or undefined when there is none. */
  get(key: IDBValidKey): Promise<unknown>;
  put(key: IDBValidKey, value: unknown): Promise<"put">;
  clear(): Promise<"cleared">;
};

/**
 * A transaction that writes, and aborts when disposed unless it was committed, so `using` undoes
 * everything it wrote when the scope ends early.
 */
type Writing = Disposable & {
  readonly store: Store;
  /** Commits what was written, and waits until it's stored. */
  commit(): Promise<"committed">;
};

/** An open database that closes when disposed. */
export type Database = Disposable & {
  /**
   * The values under `keys` in one store, each undefined where there is none, read in a
   * transaction of their own that has ended when this gives them back: a read has nothing to
   * undo, and no transaction outlives it.
   */
  read(store: string, keys: readonly IDBValidKey[]): Promise<unknown[]>;
  /** Starts a transaction that writes to one store. */
  startWriting(store: string): Writing;
};

/** Whether an error is the browser's `InvalidStateError`. */
const isInvalidState = (error: unknown): boolean =>
  error instanceof DOMException && error.name === "InvalidStateError";

function createWriting(transaction: IDBTransaction, name: string): Writing {
  const objectStore = transaction.objectStore(name);
  let isFinished = false;
  let isCommitting = false;
  const { promise: finished, resolve: finish, reject: fail } = Promise.withResolvers<"committed">();
  transaction.addEventListener("complete", () => {
    isFinished = true;
    finish("committed");
  });
  transaction.addEventListener("abort", () => {
    isFinished = true;
    fail(transaction.error ?? new Error("An IndexedDB transaction was aborted."));
  });
  // A transaction that's disposed without committing rejects `finished` on purpose; nothing waits
  // for it then, so the rejection is handled here.
  finished.catch(() => "aborted");

  return {
    store: {
      get: (key) => waitFor<unknown>(objectStore.get(key)),
      put: async (key, value) => {
        await waitFor(objectStore.put(value, key));
        return "put";
      },
      clear: async () => {
        await waitFor(objectStore.clear());
        return "cleared";
      },
    },
    commit() {
      isCommitting = true;
      transaction.commit();
      return finished;
    },
    [Symbol.dispose]() {
      // A commit on its way is let finish; one that ended, either way, has nothing left to undo.
      if (isFinished || isCommitting) return;

      try {
        transaction.abort();
      } catch (error) {
        // Committing already, by itself: the caller awaited something other than its requests,
        // which the module's doc warns against. Its writes are stored, and there's nothing to
        // abort; anything else is a mistake, and goes on.
        if (!isInvalidState(error)) throw error;

        console.warn("[indexed-database] a transaction committed before its scope ended", name);
      }
    },
  };
}

/** Reads values in a readonly transaction of their own, and waits until it has ended. */
async function readValues(
  database: IDBDatabase,
  name: string,
  keys: readonly IDBValidKey[],
): Promise<unknown[]> {
  const transaction = database.transaction(name, "readonly");
  const store = transaction.objectStore(name);
  const { promise: ended, resolve: end, reject: fail } = Promise.withResolvers<"ended">();
  transaction.addEventListener("complete", () => {
    end("ended");
  });
  transaction.addEventListener("abort", () => {
    fail(transaction.error ?? new Error("An IndexedDB transaction was aborted."));
  });
  // A failed read aborts the transaction before anything awaits `ended`; its own error is thrown.
  ended.catch(() => "aborted");
  const values = await Promise.all(keys.map((key) => waitFor<unknown>(store.get(key))));
  await ended;
  return values;
}

/** The browser's IndexedDB, or undefined where there is none or reading it throws. */
function findFactory(): IDBFactory | undefined {
  try {
    // Reading it throws a SecurityError where storage is blocked, as for an opaque origin.
    return typeof indexedDB === "undefined" ? undefined : indexedDB;
  } catch {
    return undefined;
  }
}

/**
 * Opens a database, or "unavailable" where the browser offers no IndexedDB, as some private windows
 * don't, or blocks it.
 *
 * @param upgrade - Makes the stores: called when the database is new, or older than `version`.
 * @throws {DOMException} A `VersionError` when the database is newer than `version`, which a newer
 *   version of the app made: "unavailable" would read as "nothing stored", and it isn't.
 */
export async function open(
  name: string,
  version: number,
  upgrade: (database: IDBDatabase) => void,
): Promise<Result<Database, "unavailable">> {
  const factory = findFactory();
  if (factory === undefined) return "unavailable";

  let request: IDBOpenDBRequest;
  try {
    // Blocked storage can throw here at once, rather than through the request's error.
    request = factory.open(name, version);
  } catch (error) {
    console.warn("[indexed-database] IndexedDB is blocked", name, error);
    return "unavailable";
  }

  request.addEventListener("upgradeneeded", () => {
    upgrade(request.result);
  });
  let database: IDBDatabase;
  try {
    database = await waitFor(request);
  } catch (error) {
    if (error instanceof DOMException && error.name === "VersionError") throw error;

    console.warn("[indexed-database] the database couldn't be opened", name, error);
    return "unavailable";
  }

  // Another tab opening a newer version waits until every connection closes: let it.
  database.addEventListener("versionchange", () => {
    database.close();
  });
  return {
    read: (store, keys) => readValues(database, store, keys),
    startWriting: (store) => createWriting(database.transaction(store, "readwrite"), store),
    [Symbol.dispose]() {
      database.close();
    },
  };
}
