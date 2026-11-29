import { describe, expect, it } from "vitest";

import { createExampleWeek } from "../plan/example.ts";
import * as local from "./local.ts";
import { PLAN_KEY } from "./local.ts";
import { createPredictableIds } from "../plan/test-data.ts";

const NOW = Temporal.Instant.from("2026-10-15T08:00:00Z");

class MemoryStorage implements Storage {
  #items = new Map<string, string>();
  get length() {
    return this.#items.size;
  }
  clear() {
    this.#items.clear();
  }
  // oxlint-disable-next-line week-budget-planner/no-shared-noun -- getItem, setItem and removeItem are the Storage interface's own methods, which this class stands in for.
  getItem(key: string) {
    return this.#items.get(key) ?? null;
  }
  // oxlint-disable-next-line week-budget-planner/function-starts-with-verb -- the Storage interface's own method, which this class stands in for.
  key(index: number) {
    return this.#items.keys().toArray()[index] ?? null;
  }
  removeItem(key: string) {
    this.#items.delete(key);
  }
  setItem(key: string, value: string) {
    this.#items.set(key, value);
  }
}

const createEventTarget = () => {
  const target = new EventTarget();
  return Object.assign(target, {
    dispatchStorage(key: string | null) {
      // Node has no StorageEvent, so a plain event carries the key.
      target.dispatchEvent(Object.assign(new Event("storage"), { key }));
    },
  });
};

const createExample = () => createExampleWeek(NOW, createPredictableIds());
/** The value of a Result the test expects to have one. */
function readValue<Value>(result: Value | "newer-version"): Value {
  if (result === "newer-version") throw new Error("The store answered newer-version.");

  return result;
}

const createFile = (text: string, name: string) =>
  new File([text], name, { type: name.endsWith(".json") ? "application/json" : "" });

describe("localStorage store", () => {
  it("starts empty, then keeps what was saved", async () => {
    const storage = new MemoryStorage();
    const store = local.create(storage, createEventTarget());
    expect(await store.load()).toMatchObject({ isStored: false });
    expect(await store.save(undefined, createExample(), NOW)).toBe("saved");
    expect(await local.create(storage, createEventTarget()).load()).toEqual({
      plan: createExample(),
      isStored: true,
    });
  });

  it("exports and imports .json and refuses .db files", async () => {
    const storage = new MemoryStorage();
    const store = local.create(storage, createEventTarget());
    expect(await store.save(undefined, createExample(), NOW)).toBe("saved");
    const exported = readValue(
      await store.exportFile(Temporal.PlainDateTime.from("2026-10-15T09:05")),
    );
    expect(exported.filename).toBe("week-budget-planner-2026-10-15-09-05-00.json");
    expect(await store.wipe()).toBe("wiped");
    expect(storage.getItem(PLAN_KEY)).toBeNull();
    expect(await store.importFile(createFile(await exported.blob.text(), "backup.json"))).toBe(
      "imported",
    );
    expect(readValue(await store.load()).plan).toEqual(createExample());
    expect(await store.importFile(createFile("SQLite", "backup.db"))).toBe("needs-database");
  });

  it("refuses a .json file that isn't a plan and keeps the stored plan", async () => {
    const storage = new MemoryStorage();
    const store = local.create(storage, createEventTarget());
    expect(await store.save(undefined, createExample(), NOW)).toBe("saved");
    expect(await store.importFile(createFile('{"name": "notes"}', "notes.json"))).toBe(
      "invalid-file",
    );
    expect(await store.importFile(createFile("{broken", "broken.json"))).toBe("invalid-file");
    expect(await store.importFile(createFile('{"version": 3}', "newer.json"))).toBe(
      "newer-version",
    );
    expect(readValue(await store.load()).plan).toEqual(createExample());
  });

  it("leaves a plan saved by a newer version alone", async () => {
    const storage = new MemoryStorage();
    const newer = JSON.stringify({ version: 3, activities: [{ id: "a", name: "Unknown to us" }] });
    storage.setItem(PLAN_KEY, newer);
    const store = local.create(storage, createEventTarget());
    expect(await store.load()).toBe("newer-version");
    expect(await store.save(undefined, createExample(), NOW)).toBe("newer-version");
    expect(await store.exportFile(Temporal.Now.plainDateTimeISO())).toBe("newer-version");
    expect(storage.getItem(PLAN_KEY)).toBe(newer);
  });

  it("stops saving once another tab saved with a newer version", async () => {
    const storage = new MemoryStorage();
    const store = local.create(storage, createEventTarget());
    expect(await store.save(undefined, createExample(), NOW)).toBe("saved");
    const newer = JSON.stringify({ version: 3 });
    storage.setItem(PLAN_KEY, newer);
    expect(await store.save(createExample(), createExample(), NOW)).toBe("newer-version");
    expect(storage.getItem(PLAN_KEY)).toBe(newer);
  });

  it("reports changes from other tabs", () => {
    const target = createEventTarget();
    const store = local.create(new MemoryStorage(), target);
    let calls = 0;
    const stop = store.onExternalChange(() => {
      calls++;
    });
    target.dispatchStorage(PLAN_KEY);
    target.dispatchStorage("something-else");
    stop();
    target.dispatchStorage(PLAN_KEY);
    expect(calls).toBe(1);
  });
});
