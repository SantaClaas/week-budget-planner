import {
  drizzle,
  type SqliteProxyExecutors,
  type SqliteRemoteDatabase,
} from "drizzle-orm/sqlite-proxy";
import { tursoDatabaseCodecs } from "drizzle-orm/tursodatabase/codecs";

import type { Result } from "../result.ts";
import { isSqlValue, type QueryService, type RowMode, type SqlValue } from "./connection.ts";

export type Database = SqliteRemoteDatabase;

/** Drizzle types its parameters as `any[]`. Every one has to be a value SQLite can store. */
function checkParameters(parameters: unknown[]): SqlValue[] {
  return parameters.map((parameter) => {
    if (!isSqlValue(parameter)) throw new TypeError(`Can't store ${typeof parameter} in SQLite.`);

    return parameter;
  });
}

/**
 * Drizzle's proxy callback can only give back rows or throw, so this carries a query service's
 * "newer-version" through Drizzle. It never leaves this module: {@link runOnDatabase} turns it back
 * into the value.
 */
class NewerVersionThroughDrizzle extends Error {}

/** Whether the error, or one it wraps, is a newer version: Drizzle wraps a failed query's error. */
function isNewerVersion(error: unknown): boolean {
  for (let layer = error; layer instanceof Error; layer = layer.cause) {
    if (layer instanceof NewerVersionThroughDrizzle) return true;
  }

  return false;
}

/** The service's answer as Drizzle takes it: the rows, or a throw for "newer-version". */
function readRows<Rows>(answer: Result<Rows, "newer-version">): Rows {
  if (answer === "newer-version") {
    throw new NewerVersionThroughDrizzle("A newer version of the app has the database.");
  }

  return answer;
}

/**
 * Runs Drizzle queries on a database from {@link createDatabase}, and gives back "newer-version"
 * instead of their result when a newer version of the app made the database or runs in another
 * tab. Every other error still throws.
 */
export async function runOnDatabase<Value>(
  queries: () => Promise<Value>,
): Promise<Result<Value, "newer-version">> {
  try {
    return await queries();
  } catch (error) {
    if (isNewerVersion(error)) return "newer-version";

    throw error;
  }
}

/**
 * The app's Drizzle instance. It has no database of its own: Drizzle builds the SQL and hands it to
 * the query service, which runs it on the leader tab's database (locally or over the broadcast
 * channel). Multi-statement actions use `database.batch([...])`, which the service runs in one
 * transaction on the leader, so no other tab's query can land in between. Run its queries through
 * {@link runOnDatabase}, which turns a newer version back into a value.
 */
export function createDatabase(service: QueryService): Database {
  // The parameters are checked before the query reaches the service, which only takes SQL values.
  const queryRows = async (
    sql: string,
    parameters: unknown[],
    method: "get" | "all",
    rowMode: RowMode = "array",
  ): Promise<unknown> =>
    readRows(await service.query(sql, checkParameters(parameters), method, rowMode)).rows;
  return drizzle(
    {
      // Drizzle types each executor's rows by the row mode it asks for, and the service gives them
      // back in that mode, from the leader tab, which no type can follow (see connection.test.ts).
      // oxlint-disable-next-line typescript/consistent-type-assertions -- Drizzle types the rows by the row mode, which the service follows at runtime.
      get: ((sql, parameters, rowMode) =>
        queryRows(sql, parameters, "get", rowMode)) as SqliteProxyExecutors["get"],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- Drizzle types the rows by the row mode, which the service follows at runtime.
      all: ((sql, parameters, rowMode) =>
        queryRows(sql, parameters, "all", rowMode)) as SqliteProxyExecutors["all"],
      run: async (sql, parameters) =>
        readRows(await service.query(sql, checkParameters(parameters), "run", "array")).rows,
      batch: async (statements) => {
        const checked = statements.map((statement) => ({
          ...statement,
          params: checkParameters(statement.params),
        }));
        return readRows(await service.runBatch(checked)).map(({ rows }) => rows);
      },
    },
    // The service runs every query on Turso, so its values are decoded as Turso's own driver does:
    // without these, an integer column in boolean mode would stay 0 or 1.
    { codecs: tursoDatabaseCodecs },
  );
}
