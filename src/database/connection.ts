import type { Result } from "../result.ts";

/** A value SQLite can store, as Drizzle and Turso pass them. */
export type SqlValue = string | number | bigint | null | Uint8Array;

export const isSqlValue = (value: unknown): value is SqlValue =>
  value === null ||
  typeof value === "string" ||
  typeof value === "number" ||
  typeof value === "bigint" ||
  value instanceof Uint8Array;

/** Drizzle's sqlite-proxy executors. */
type QueryMethod = "run" | "all" | "get";

/**
 * How Drizzle's sqlite-proxy wants each row: as an array of column values in column order, or as
 * an object keyed by column name. "run" gives back no rows, so it ignores the mode.
 */
export type RowMode = "array" | "object";

/**
 * One statement for {@link QueryService.runBatch}, as Drizzle's sqlite-proxy hands it over: Drizzle
 * leaves out the row mode for "run". `params` and `rowMode` are Drizzle's names, so they stay as
 * they are here.
 */
type BatchStatement = {
  sql: string;
  params: SqlValue[];
  method: QueryMethod;
  rowMode?: RowMode | undefined;
};

/**
 * What Drizzle's sqlite-proxy expects back, in the row mode it asked for. For "get" it is one row
 * (or undefined), for "all" a list of rows; "run" returns no rows.
 */
type QueryResult = { rows: unknown };

/**
 * The SQL surface every tab uses. The leader tab runs it on its local database; other tabs reach
 * it over a BroadcastChannel (see client.ts), so every method is async and every value is
 * structured-cloneable. Each gives back "newer-version" instead of rows when a newer version of
 * the app made the database or runs in another tab, so nothing was run.
 */
export type QueryService = {
  query(
    sql: string,
    parameters: SqlValue[],
    method: QueryMethod,
    rowMode: RowMode,
  ): Promise<Result<QueryResult, "newer-version">>;
  /** Runs every statement in one transaction, rolling back if any fails. */
  runBatch(statements: BatchStatement[]): Promise<Result<QueryResult[], "newer-version">>;
};

/** The subset of the Turso database API this app uses. Both the wasm and the Node package fit it. */
export interface TursoConnection {
  // oxlint-disable-next-line week-budget-planner/function-starts-with-verb -- Turso's own method, which this interface describes.
  exec(sql: string): Promise<void>;
  prepare(sql: string): Promise<TursoStatement>;
  close(): Promise<void>;
}

interface TursoStatement {
  // oxlint-disable-next-line week-budget-planner/function-starts-with-verb -- Turso's own method, which this interface describes.
  raw(raw?: boolean): this;
  run(...parameters: SqlValue[]): Promise<unknown>;
  get(...parameters: SqlValue[]): Promise<unknown>;
  // oxlint-disable-next-line week-budget-planner/function-starts-with-verb -- Turso's own method, which this interface describes.
  all(...parameters: SqlValue[]): Promise<unknown[]>;
}

async function execute(
  connection: TursoConnection,
  sql: string,
  parameters: SqlValue[],
  method: QueryMethod,
  rowMode: RowMode | undefined,
): Promise<QueryResult> {
  const statement = await connection.prepare(sql);
  if (method === "run") {
    await statement.run(...parameters);
    return { rows: [] };
  }

  // Turso's raw mode gives each row as an array, and otherwise as an object by column name.
  statement.raw(rowMode !== "object");
  // One row, or undefined when nothing matched.
  if (method === "get") return { rows: await statement.get(...parameters) };

  return { rows: await statement.all(...parameters) };
}

/** A transaction: commit() keeps its statements, and disposing it uncommitted rolls them back. */
type Transaction = AsyncDisposable & { commit(): Promise<void> };

/**
 * Starts a transaction on the connection. Declared with `await using`, everything since rolls back
 * however the scope ends, a programming mistake included, unless commit() ran first.
 */
export async function startTransaction(connection: TursoConnection): Promise<Transaction> {
  await connection.exec("BEGIN");
  let isCommitted = false;
  return {
    async commit() {
      await connection.exec("COMMIT");
      isCommitted = true;
    },
    async [Symbol.asyncDispose]() {
      if (isCommitted) return;

      await connection.exec("ROLLBACK");
    },
  };
}

/**
 * The {@link QueryService} for a local connection: the leader tab's, or a test database.
 *
 * @param getConnection - Gives back the connection, or "newer-version" for a database that a newer
 *   version of the app made.
 */
export function createLocalQueryService(
  getConnection: () => Promise<Result<TursoConnection, "newer-version">>,
): QueryService {
  return {
    async query(sql, parameters, method, rowMode) {
      const connection = await getConnection();
      if (connection === "newer-version") return connection;

      return execute(connection, sql, parameters, method, rowMode);
    },
    async runBatch(statements) {
      const connection = await getConnection();
      if (connection === "newer-version") return connection;

      await using transaction = await startTransaction(connection);
      const results: QueryResult[] = [];
      for (const { sql, params: parameters, method, rowMode } of statements) {
        // One after another, in order, inside the transaction.
        // oxlint-disable-next-line no-await-in-loop -- a transaction runs its statements in order.
        results.push(await execute(connection, sql, parameters, method, rowMode));
      }

      await transaction.commit();
      return results;
    },
  };
}
