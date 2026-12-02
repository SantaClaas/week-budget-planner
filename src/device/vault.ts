/**
 * The device's vault: an IndexedDB database apart from the plan's, for what belongs to this browser
 * and never goes into an export, so an import never brings it either. It holds the device's keys
 * (./key.ts) and the group the device syncs in (src/sync/group.ts), one record each in one store,
 * and Delete all data empties it, as clearing the browser's data would.
 */
import * as indexedDatabase from "../indexed-database.ts";
import type { Result } from "../result.ts";

const DATABASE_NAME = "week-budget-planner-keys";
const DATABASE_VERSION = 1;
/** The one store; its records are named by their keys. */
export const STORE_NAME = "keys";

/** Opens the vault, making its store the first time, or "unavailable" without IndexedDB. */
export const open = (): ReturnType<typeof indexedDatabase.open> =>
  indexedDatabase.open(DATABASE_NAME, DATABASE_VERSION, (database) => {
    database.createObjectStore(STORE_NAME);
  });

/** Empties the vault: the device is new afterwards. */
export async function empty(): Promise<Result<"emptied", "unavailable">> {
  const opened = await open();
  if (opened === "unavailable") return opened;

  using database = opened;
  using transaction = database.startTransaction(STORE_NAME, "readwrite");
  await transaction.store.clear();
  await transaction.commit();
  return "emptied";
}
