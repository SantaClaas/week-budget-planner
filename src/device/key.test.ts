import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { create, load } from "./key.ts";
import { empty } from "./vault.ts";

/** A request's result. */
function waitFor<Value>(request: IDBRequest<Value>): Promise<Value> {
  const { promise, resolve, reject } = Promise.withResolvers<Value>();
  request.addEventListener("success", () => {
    resolve(request.result);
  });
  request.addEventListener("error", () => {
    reject(request.error ?? new Error("A request in the test failed."));
  });
  return promise;
}

/** The keys' database as the module keeps it, for reading and changing what's stored. */
async function openStore(mode: IDBTransactionMode): Promise<IDBObjectStore> {
  const database = await waitFor(indexedDB.open("week-budget-planner-keys"));
  return database.transaction("keys", mode).objectStore("keys");
}

/** The ciphertext of a stored node key, or a throw when the record isn't one. */
function readCiphertext(record: unknown): Uint8Array<ArrayBuffer> {
  const ciphertext: unknown =
    typeof record === "object" && record !== null && "ciphertext" in record
      ? record.ciphertext
      : undefined;
  if (!(ciphertext instanceof ArrayBuffer)) throw new TypeError("The record has no ciphertext.");

  return new Uint8Array(ciphertext);
}

beforeEach(() => {
  // A new, empty IndexedDB for each test.
  vi.stubGlobal("indexedDB", new IDBFactory());
});

describe("the device's key", () => {
  it("isn't there before syncing is turned on", async () => {
    expect(await load()).toBeUndefined();
  });

  it("is made once, as 32 bytes, and read back the same", async () => {
    const created = await create();
    expect(created).toBeInstanceOf(Uint8Array);
    expect(created).toHaveLength(32);

    expect(await load()).toEqual(created);
    expect(await create()).toEqual(created);
  });

  it("is the same key for two tabs that turn syncing on at once", async () => {
    const [first, second] = await Promise.all([create(), create()]);
    expect(second).toEqual(first);
    expect(await load()).toEqual(first);
  });

  it("is stored wrapped, with a storage key the page can't read", async () => {
    const created = await create();
    const store = await openStore("readonly");
    const [storageKey, wrapped] = await Promise.all([
      waitFor<unknown>(store.get("storage")),
      waitFor<unknown>(store.get("node")),
    ]);

    expect(storageKey).toBeInstanceOf(CryptoKey);
    expect(storageKey).toMatchObject({ extractable: false });
    // The stored bytes aren't the key's: 32 bytes and AES-GCM's 16-byte tag, encrypted.
    const ciphertext = readCiphertext(wrapped);
    expect(ciphertext).toHaveLength(48);
    expect(ciphertext.subarray(0, 32)).not.toEqual(created);
  });

  it("says a key it can't unwrap is unreadable, and keeps it", async () => {
    expect(await create()).toHaveLength(32);
    const store = await openStore("readwrite");
    const wrapped = await waitFor<unknown>(store.get("node"));
    const ciphertext = readCiphertext(wrapped);
    // Every bit flipped, in the record's own bytes.
    ciphertext.set(ciphertext.map((byte) => byte ^ 0xff));
    await waitFor(store.put(wrapped, "node"));

    expect(await load()).toBe("unreadable");
    expect(await create()).toBe("unreadable");
  });

  it.each(["storage", "node"])(
    "stays unreadable when only one of its records is gone, the %s one",
    async (record) => {
      expect(await create()).toHaveLength(32);
      const store = await openStore("readwrite");
      await waitFor(store.delete(record));

      expect(await load()).toBe("unreadable");
      expect(await create()).toBe("unreadable");
    },
  );

  it("is gone after it's removed, and a new one is made next time", async () => {
    const first = await create();
    expect(await empty()).toBe("emptied");
    expect(await load()).toBeUndefined();

    const second = await create();
    expect(second).toHaveLength(32);
    expect(second).not.toEqual(first);
  });
});
