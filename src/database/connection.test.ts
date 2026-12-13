import { connect } from "@tursodatabase/database";
import { eq, sql } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";

import { createLocalQueryService, isSqlValue } from "./connection.ts";
import { createDatabase } from "./drizzle.ts";

// Drizzle types query parameters as `any[]`, so the app checks them at runtime instead (see Where
// rules are enforced in docs/guidelines/principles.md).

describe("query parameters", () => {
  it("accepts exactly the values SQLite can store", () => {
    for (const value of ["text", 1.5, 2n, null, new Uint8Array([1])])
      expect(isSqlValue(value)).toBe(true);

    for (const value of [undefined, true, {}, [], new Date(0), () => 0])
      expect(isSqlValue(value)).toBe(false);
  });

  it("refuses a query with a parameter SQLite can't store", async () => {
    const connection = await connect(":memory:");
    const database = createDatabase(createLocalQueryService(() => Promise.resolve(connection)));
    // Drizzle wraps every error its executors throw, so the refusal is the error's cause.
    await expect(database.run(sql`SELECT ${{ not: "a value" }}`)).rejects.toHaveProperty(
      "cause.message",
      expect.stringMatching(/Can't store object/u),
    );
    await expect(database.get(sql`SELECT ${"fine"} AS value`)).resolves.toEqual({ value: "fine" });
  });
});

// createDatabase asserts that the service gives each executor its rows in the row mode Drizzle asked
// for, which no type can follow from the leader tab (see drizzle.ts). These pin that it does, in
// both modes: Drizzle's own query builder asks for arrays, and its raw `get` and `all` for objects.

const notes = sqliteTable("notes", {
  id: integer().primaryKey(),
  text: text().notNull(),
  isDone: integer("is_done", { mode: "boolean" }).notNull(),
});

/** A database through the local query service, with two notes. */
async function createNotes() {
  const connection = await connect(":memory:");
  const database = createDatabase(createLocalQueryService(() => Promise.resolve(connection)));
  await database.run(
    sql`CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL, is_done INTEGER NOT NULL)`,
  );
  await database.insert(notes).values([
    { id: 1, text: "first", isDone: true },
    { id: 2, text: "second", isDone: false },
  ]);
  return database;
}

describe("rows in each row mode", () => {
  it("gives get one row or none, as an object", async () => {
    const database = await createNotes();
    await expect(database.get(sql`SELECT text FROM notes WHERE id = ${1}`)).resolves.toEqual({
      text: "first",
    });
    await expect(
      database.get(sql`SELECT text FROM notes WHERE id = ${3}`),
    ).resolves.toBeUndefined();
  });

  it("gives get one row or none, as an array the query builder maps", async () => {
    const database = await createNotes();
    await expect(database.select().from(notes).where(eq(notes.id, 2)).get()).resolves.toEqual({
      id: 2,
      text: "second",
      isDone: false,
    });
    await expect(
      database.select().from(notes).where(eq(notes.id, 3)).get(),
    ).resolves.toBeUndefined();
  });

  it("gives all its rows as objects", async () => {
    const database = await createNotes();
    await expect(database.all(sql`SELECT id, text FROM notes ORDER BY id`)).resolves.toEqual([
      { id: 1, text: "first" },
      { id: 2, text: "second" },
    ]);
  });

  it("gives all its rows as arrays the query builder maps, booleans decoded", async () => {
    const database = await createNotes();
    await expect(database.select().from(notes).orderBy(notes.id).all()).resolves.toEqual([
      { id: 1, text: "first", isDone: true },
      { id: 2, text: "second", isDone: false },
    ]);
  });

  it("gives a batch each statement's rows, in order", async () => {
    const database = await createNotes();
    await expect(
      database.batch([
        database.select().from(notes).where(eq(notes.id, 1)),
        database.select({ text: notes.text }).from(notes).orderBy(notes.id),
        database.update(notes).set({ isDone: true }).where(eq(notes.id, 2)),
        database.select().from(notes).where(eq(notes.id, 2)),
      ]),
    ).resolves.toEqual([
      [{ id: 1, text: "first", isDone: true }],
      [{ text: "first" }, { text: "second" }],
      expect.anything(),
      [{ id: 2, text: "second", isDone: true }],
    ]);
  });
});
