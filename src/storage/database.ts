import { databaseService, getDatabase, onNewerVersion } from "../database/client.ts";

export { hasDatabaseFile, removeBrokenDatabase } from "../database/client.ts";
import { runOnDatabase } from "../database/drizzle.ts";
import { createRandomNodeId } from "../database/node.ts";
import {
  addDevice,
  dropMarkers,
  dropRows,
  loadPlan,
  loadProgress,
  loadRows,
  removeDevice,
  saveAction,
  saveMerge,
  saveProgress,
} from "../database/plan-repository.ts";
import { replay } from "../merge/replay.ts";
import * as size from "../database/size.ts";
import type { Plan } from "../plan/index.ts";
import { broadcastMessage, listenForBroadcasts } from "../broadcast/index.ts";
import type { Result } from "../result.ts";
import * as jsonFile from "./json-file.ts";
import { createExportName, type PlanStore } from "./plan-store.ts";
import { randomIds } from "../plan/index.ts";
import type { DeviceKey } from "../device/index.ts";
import type { DeviceValues } from "../merge/change.ts";
import type { Keeper } from "../sync/engine.ts";

/**
 * The lock every tab's save holds while it reads the rows and writes the change, so no other save
 * lands in between: two would otherwise read the same rows and clock, and the later write would
 * undo the earlier one.
 */
const SAVE_LOCK = "week-budget-planner.save";

/**
 * What this tab tells itself, since a BroadcastChannel never delivers a message back to the tab
 * that posted it: "saved" after each of its own saves, which the sync engine sends on, and
 * "merged" after the engine saved what another device sent, which this tab's planner shows.
 */
const changes = new EventTarget();

/**
 * Saves one action through the rows, under the save lock.
 *
 * @param update - The action: it gets the plan the rows show and gives back the plan after.
 */
const saveUnderLock = (
  database: ReturnType<typeof getDatabase>,
  update: (before: Plan) => Plan,
  now: Temporal.Instant,
): Promise<Result<Plan, "newer-version">> =>
  navigator.locks.request(SAVE_LOCK, () =>
    runOnDatabase(() => saveAction(database, update, now, createRandomNodeId)),
  );

/** Replaces the stored plan with an imported one, as one save, and tells the other tabs. */
async function replacePlan(
  database: ReturnType<typeof getDatabase>,
  imported: Plan,
): Promise<Result<"imported", "newer-version">> {
  const replaced = await saveUnderLock(database, () => imported, Temporal.Now.instant());
  if (replaced === "newer-version") return replaced;

  broadcastMessage({ type: "plan-changed" });
  changes.dispatchEvent(new Event("saved"));
  return "imported";
}

/** The full level: the SQLite database in OPFS, shared by every tab through the leader. */
export function create(): PlanStore {
  const database = getDatabase();
  return {
    level: "full",
    load: () => runOnDatabase(() => loadPlan(database, randomIds)),
    async save(before, after, now) {
      // The rows may hold another tab's change made since `before`, so only what the action
      // changed is applied to them (see merge/replay.ts). Without a `before`, nothing is stored yet.
      const update = (stored: Plan): Plan =>
        before === undefined ? after : replay(stored, before, after);
      const saved = await saveUnderLock(database, update, now);
      if (saved === "newer-version") return saved;

      broadcastMessage({ type: "plan-changed" });
      changes.dispatchEvent(new Event("saved"));
      return "saved";
    },
    async exportFile(at) {
      const bytes = await databaseService.exportFile();
      if (bytes === "newer-version") return bytes;

      return {
        blob: new Blob([bytes], { type: "application/vnd.sqlite3" }),
        filename: createExportName(at, "db"),
      };
    },
    async importFile(file) {
      // A database file: the leader checks it, writes it to OPFS and reloads every tab, this one too.
      if (!jsonFile.isJson(file)) {
        return databaseService.importFile(new Uint8Array(await file.arrayBuffer()));
      }

      // A plan exported at a limited level: replace the stored plan with it.
      const imported = await jsonFile.read(file);
      if (typeof imported === "string") return imported;

      return replacePlan(database, imported);
    },
    measureSize: () => size.measure(databaseService),
    wipe: () => databaseService.wipe(),
    onExternalChange(callback) {
      const stopListening = listenForBroadcasts(() => {
        callback();
      });
      // Stepping down for a newer version changes what this tab can load, so it counts too.
      const stopWatchingVersions = onNewerVersion(callback);
      // Another device's rows, merged in this tab by the sync engine.
      changes.addEventListener("merged", callback);
      return () => {
        stopListening();
        stopWatchingVersions();
        changes.removeEventListener("merged", callback);
      };
    },
  };
}

/**
 * A database call's value for the sync engine, or a throw for "newer-version": the engine can't go
 * on, and the step that ran into it ends.
 */
async function runForEngine<Value>(operation: () => Promise<Value>): Promise<Value> {
  const value = await runOnDatabase(operation);
  if (value === "newer-version") throw new Error("A newer version of the app runs in another tab.");

  return value;
}

/**
 * The sync engine's storage (see `Keeper` in src/sync/engine.ts): the rows through the same
 * database and save lock as every tab's saves, so a merge is made on the rows as they are and no
 * save lands between it and its write.
 */
export function createKeeper(): Keeper {
  const database = getDatabase();

  return {
    hold: (work) =>
      navigator.locks.request(SAVE_LOCK, async () => {
        const { rows, origins, counter } = await runForEngine(() => loadRows(database));
        return work({ rows, origins, counter });
      }),
    saveMerge: (merged, now) =>
      runForEngine(() => saveMerge(database, merged, now, createRandomNodeId)),
    saveProgress: (peer, progress) => runForEngine(() => saveProgress(database, peer, progress)),
    dropMarkers: (markers) => runForEngine(() => dropMarkers(database, markers)),
    announce() {
      broadcastMessage({ type: "plan-changed" });
      changes.dispatchEvent(new Event("merged"));
    },
    onLocalChange(callback) {
      // Another tab's save arrives as a broadcast, and this tab's own as "saved".
      const stopListening = listenForBroadcasts(() => {
        callback();
      });
      changes.addEventListener("saved", callback);
      return () => {
        stopListening();
        changes.removeEventListener("saved", callback);
      };
    },
  };
}

/** How far this device and each other one have each other's changes, as stored. */
export const loadSyncProgress = (): Promise<
  Result<Awaited<ReturnType<typeof loadProgress>>, "newer-version">
> => runOnDatabase(() => loadProgress(getDatabase()));

/**
 * Adds a device to the device list, such as this device joining it, unless it's listed already,
 * checked and written under one hold of the save lock like any action, and tells the tabs and the
 * sync engine, which sends it to the other devices.
 */
export async function addDeviceRow(
  device: DeviceValues,
  now: Temporal.Instant,
): Promise<Result<"listed" | "added", "newer-version">> {
  const database = getDatabase();
  const added = await navigator.locks.request(SAVE_LOCK, () =>
    runOnDatabase(() => addDevice(database, device, now, createRandomNodeId)),
  );
  if (added !== "added") return added;

  broadcastMessage({ type: "plan-changed" });
  changes.dispatchEvent(new Event("saved"));
  return added;
}

/**
 * Removes a device from the device list, checked and written under one hold of the save lock like
 * any action (see `removeDevice` in src/database/plan-repository.ts), and tells the tabs and the
 * sync engine, which stops letting the device connect and sends the removal to the other devices.
 */
export async function removeDeviceRow(
  device: DeviceKey,
  now: Temporal.Instant,
): Promise<Result<"removed" | "unlisted", "newer-version">> {
  const database = getDatabase();
  const removed = await navigator.locks.request(SAVE_LOCK, () =>
    runOnDatabase(() => removeDevice(database, device, now, createRandomNodeId)),
  );
  if (removed !== "removed") return removed;

  broadcastMessage({ type: "plan-changed" });
  changes.dispatchEvent(new Event("saved"));
  return removed;
}

/**
 * Drops, without deletion markers, what doesn't carry over into a group this device joins or past
 * one it was removed from: the device list and progress of a group it was in, and its plan, when it
 * takes the group's (see `dropRows` in src/database/plan-repository.ts). Tells the tabs, which show
 * the empty plan until the group's arrives.
 */
export async function dropPlan(choice: {
  readonly isPlanDropped: boolean;
}): Promise<Result<"dropped", "newer-version">> {
  const database = getDatabase();
  const dropped = await navigator.locks.request(SAVE_LOCK, () =>
    runOnDatabase(() => dropRows(database, choice.isPlanDropped)),
  );
  if (dropped === "newer-version") return dropped;

  broadcastMessage({ type: "plan-changed" });
  changes.dispatchEvent(new Event("merged"));
  return "dropped";
}
