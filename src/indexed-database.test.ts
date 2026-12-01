import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { open, type Database } from "./indexed-database.ts";

/** Makes no stores: for a database that's never opened. */
function skipUpgrade(): void {
  // Nothing to make.
}

beforeEach(() => {
  // A new, empty IndexedDB for each test.
  vi.stubGlobal("indexedDB", new IDBFactory());
});

/** The test's database, with one store, or a throw where it couldn't be opened. */
async function openTestDatabase(): Promise<Database> {
  const opened = await open("test", 1, (database) => {
    database.createObjectStore("things");
  });
  if (opened === "unavailable") throw new TypeError("The test's database didn't open.");

  return opened;
}

/** The value under `key`, read in a transaction of its own. */
async function read(database: Database, key: string): Promise<unknown> {
  using transaction = database.startTransaction("things", "readonly");
  return await transaction.store.get(key);
}

describe("IndexedDB with promises and using", () => {
  it("keeps what a committed transaction wrote", async () => {
    using database = await openTestDatabase();
    {
      using transaction = database.startTransaction("things", "readwrite");
      expect(await transaction.store.put("gym", { hours: 4 })).toBe("put");
      expect(await transaction.commit()).toBe("committed");
    }

    expect(await read(database, "gym")).toEqual({ hours: 4 });
  });

  it("undoes what a transaction wrote when its scope ends without a commit", async () => {
    using database = await openTestDatabase();
    {
      using transaction = database.startTransaction("things", "readwrite");
      await transaction.store.put("gym", { hours: 4 });
    }

    expect(await read(database, "gym")).toBeUndefined();
  });

  it("undoes it when the scope ends with a throw, and the throw goes on", async () => {
    using database = await openTestDatabase();
    const write = async () => {
      using transaction = database.startTransaction("things", "readwrite");
      await transaction.store.put("gym", { hours: 4 });
      throw new Error("A mistake after the write.");
    };

    await expect(write()).rejects.toThrow("A mistake after the write.");
    expect(await read(database, "gym")).toBeUndefined();
  });

  it("clears a store", async () => {
    using database = await openTestDatabase();
    {
      using transaction = database.startTransaction("things", "readwrite");
      await transaction.store.put("gym", 1);
      await transaction.store.put("work", 2);
      expect(await transaction.store.clear()).toBe("cleared");
      await transaction.commit();
    }

    expect(await read(database, "work")).toBeUndefined();
  });

  it("closes the database when its scope ends, so a newer version can open", async () => {
    {
      using _database = await openTestDatabase();
    }

    const upgraded = await open("test", 2, (database) => {
      database.createObjectStore("more");
    });
    expect(upgraded).not.toBe("unavailable");
  });

  it("is unavailable without IndexedDB", async () => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(globalThis, "indexedDB");
    expect(await open("test", 1, skipUpgrade)).toBe("unavailable");
  });
});
