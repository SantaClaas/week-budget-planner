/**
 * IndexedDB with promises and `using`: a database opened with `using` closes when its scope ends,
 * and a transaction is a disposable that aborts unless it was committed, as `startTransaction` in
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

/** One object store in a transaction, its requests as promises. */
type Store = {
  /** The value under `key`, or undefined when there is none. */
  get(key: IDBValidKey): Promise<unknown>;
  put(key: IDBValidKey, value: unknown): Promise<"put">;
  clear(): Promise<"cleared">;
};

/**
 * A transaction that aborts when disposed unless it was committed, so `using` undoes everything it
 * wrote when the scope ends early.
 */
export type Transaction = Disposable & {
  readonly store: Store;
  /** Commits what was written, and waits until it's stored. */
  commit(): Promise<"committed">;
};

/** An open database that closes when disposed. */
export type Database = Disposable & {
  /** Starts a transaction on one store. */
  startTransaction(store: string, mode: IDBTransactionMode): Transaction;
};

function createTransaction(transaction: IDBTransaction, name: string): Transaction {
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

      transaction.abort();
    },
  };
}

/**
 * Opens a database, or "unavailable" where the browser offers no IndexedDB, as some private windows
 * don't.
 *
 * @param upgrade - Makes the stores: called when the database is new, or older than `version`.
 */
export async function open(
  name: string,
  version: number,
  upgrade: (database: IDBDatabase) => void,
): Promise<Result<Database, "unavailable">> {
  if (typeof indexedDB === "undefined") return "unavailable";

  const request = indexedDB.open(name, version);
  request.addEventListener("upgradeneeded", () => {
    upgrade(request.result);
  });
  let database: IDBDatabase;
  try {
    database = await waitFor(request);
  } catch (error) {
    console.warn("[indexed-database] the database couldn't be opened", name, error);
    return "unavailable";
  }

  return {
    startTransaction: (store, mode) => createTransaction(database.transaction(store, mode), store),
    [Symbol.dispose]() {
      database.close();
    },
  };
}
