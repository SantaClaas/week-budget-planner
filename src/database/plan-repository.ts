import type { BatchItem } from "drizzle-orm/batch";
import { and, eq, inArray } from "drizzle-orm";

import { make, setDevice, type DeviceValues } from "../merge/change.ts";
import { advance, issueNext } from "../merge/clock.ts";
import { convertPlan, readPlan, type Change, type Rows } from "../merge/index.ts";
import type { DeviceKey } from "../device/index.ts";
import type { ActivityRow, BlockRow, DeviceRow, SettingsRow } from "../merge/row.ts";
import { LOWEST, type NodeId, type Stamp } from "../merge/stamp/index.ts";
import { createEmptyPlan, type Plan, type IdGenerator } from "../plan/index.ts";
import { sanitizePlan } from "../plan/sanitize.ts";
import {
  NO_CHANGE,
  createEmptyOrigins,
  findLatestChange,
  incrementChangeNumber,
  noteAction,
  type ChangeNumber,
  type Origin,
  type Origins,
} from "../sync/origin.ts";
import type { Droppable } from "../sync/marker.ts";
import type { PeerProgress } from "../sync/protocol.ts";
import type { Database } from "./drizzle.ts";
import { activities, blocks, devices, node, progress, settings } from "./schema.ts";
import { sanitize as sanitizeTime } from "../merge/stamp/time.ts";
import { type ActivityId } from "../plan/activity/id.ts";
import { type BlockId } from "../plan/block/id.ts";

/** The id of the one row of the settings and the node tables. */
const SINGLE_ROW_ID = 1;

type ActivityRecord = typeof activities.$inferSelect;
type BlockRecord = typeof blocks.$inferSelect;
type SettingsRecord = typeof settings.$inferSelect;
type DeviceRecord = typeof devices.$inferSelect;

/** The columns every table of rows keeps a row's origin in, as Drizzle names them. */
type OriginRecord = Pick<SettingsRecord, "changedAt" | "changedBy">;

const readOrigin = (record: OriginRecord): Origin => ({
  counter: record.changedAt,
  sender: record.changedBy,
});

const writeOrigin = (origin: Origin): OriginRecord => ({
  changedAt: origin.counter,
  changedBy: origin.sender,
});

const readActivity = (record: ActivityRecord): ActivityRow => ({
  id: record.id,
  name: { value: record.name, stamp: record.nameStamp },
  hue: { value: record.hue, stamp: record.hueStamp },
  shape: { value: record.shape, stamp: record.shapeStamp },
  budget: {
    value: { mode: record.mode, minutes: record.budgetMinutes, days: record.days },
    stamp: record.budgetStamp,
  },
  order: { value: record.orderKey, stamp: record.orderStamp },
  existence: { value: { isDeleted: record.isDeleted }, stamp: record.existenceStamp },
});

const readBlock = (record: BlockRecord): BlockRow => ({
  id: record.id,
  time: {
    value: { day: record.day, start: record.start, length: record.length },
    stamp: record.timeStamp,
  },
  existence: {
    value: { activityId: record.activityId, isDeleted: record.isDeleted },
    stamp: record.existenceStamp,
  },
});

/** The settings row, or the settings of an empty plan with the lowest stamps when none is stored. */
const readSettings = (record: SettingsRecord | undefined): SettingsRow =>
  record === undefined
    ? convertPlan(createEmptyPlan()).settings
    : {
        dayHours: {
          start: { value: record.dayStart, stamp: record.dayStartStamp },
          end: { value: record.dayEnd, stamp: record.dayEndStamp },
        },
        exampleLoadedAt: { value: record.exampleLoadedAt, stamp: record.exampleLoadedAtStamp },
      };

const readDevice = (record: DeviceRecord): DeviceRow => ({
  id: record.id,
  identity: { value: { relay: record.relay }, stamp: record.identityStamp },
  name: { value: record.name, stamp: record.nameStamp },
  membership: {
    value: { status: record.status, proof: record.proof },
    stamp: record.membershipStamp,
  },
});

/**
 * This browser's node: its id, its clock and its counter (see What a device keeps for syncing in
 * docs/spec/self-service.md), once the first save has made them.
 */
export type StoredNode = { nodeId: NodeId; clock: Stamp; counter: ChangeNumber };

/** The higher of two counters, which can't go back. */
const findHigher = (first: ChangeNumber, second: ChangeNumber): ChangeNumber =>
  first > second ? first : second;

/** Reads this browser's node, or undefined before the first save. */
export async function loadNode(database: Database): Promise<StoredNode | undefined> {
  const record = await database.select().from(node).where(eq(node.id, SINGLE_ROW_ID)).get();
  return record && { nodeId: record.nodeId, clock: record.clock, counter: record.counter };
}

/**
 * Reads every row, deleted ones too, and this browser's node. The database's `CHECK` constraints
 * hold every value to the same rules as the merge's strict check, and its foreign key keeps every
 * block's activity row there, so the rows are taken as they are.
 *
 * @returns The rows, their origins, whether the database has ever held a plan (a settings row),
 *   the node, or undefined before the first save, and the counter: the node's, but never below the
 *   latest change of a row, which rows migrated before the first save have without a node.
 */
export async function loadRows(database: Database): Promise<{
  rows: Rows;
  origins: Origins;
  isStored: boolean;
  node: StoredNode | undefined;
  counter: ChangeNumber;
}> {
  const [settingsRecord, activityRecords, blockRecords, deviceRecords, stored] = await Promise.all([
    database.select().from(settings).where(eq(settings.id, SINGLE_ROW_ID)).get(),
    database.select().from(activities),
    database.select().from(blocks),
    database.select().from(devices),
    loadNode(database),
  ]);
  const rows: Rows = {
    activities: new Map<ActivityId, ActivityRow>(
      activityRecords.values().map((record) => [record.id, readActivity(record)]),
    ),
    blocks: new Map<BlockId, BlockRow>(
      blockRecords.values().map((record) => [record.id, readBlock(record)]),
    ),
    settings: readSettings(settingsRecord),
    devices: new Map<DeviceKey, DeviceRow>(
      deviceRecords.values().map((record) => [record.id, readDevice(record)]),
    ),
  };
  const origins: Origins = {
    activities: new Map(activityRecords.values().map((record) => [record.id, readOrigin(record)])),
    blocks: new Map(blockRecords.values().map((record) => [record.id, readOrigin(record)])),
    settings:
      settingsRecord === undefined ? createEmptyOrigins().settings : readOrigin(settingsRecord),
    devices: new Map(deviceRecords.values().map((record) => [record.id, readOrigin(record)])),
  };
  return {
    rows,
    origins,
    isStored: settingsRecord !== undefined,
    node: stored,
    counter: findHigher(stored?.counter ?? NO_CHANGE, findLatestChange(origins)),
  };
}

/**
 * Reads the plan the rows show. `isStored` is false when the database has never held a plan (first
 * run), so the caller can load the example week. The plan is sanitized all the same, as everything
 * loaded is, so `ids` gives the new ones it would need.
 */
export async function loadPlan(
  database: Database,
  ids: IdGenerator,
): Promise<{ plan: Plan; isStored: boolean }> {
  const { rows, isStored } = await loadRows(database);
  return { plan: sanitizePlan(readPlan(rows), ids), isStored };
}

/**
 * Runs the statements in one batch, or nothing when there are none. Drizzle's `batch` takes a list
 * its type proves isn't empty (`[first, ...rest]`), which a length check can't narrow an array to,
 * so the first statement is taken out and put back.
 */
async function runBatch(database: Database, statements: BatchItem<"sqlite">[]): Promise<void> {
  const [first, ...rest] = statements;
  if (first === undefined) return;

  await database.batch([first, ...rest]);
}

/** A row's origin, which the write being built has noted. */
function requireOrigin<Key>(origins: ReadonlyMap<Key, Origin>, key: Key): Origin {
  const origin = origins.get(key);
  if (origin === undefined) throw new Error(`A row to write has no origin: ${String(key)}.`);

  return origin;
}

/**
 * The statements that write a change's rows, with their origins, and the node: each row whole,
 * inserted or, when it's there, updated. A new activity's row is created at `now`.
 *
 * @param change - The rows as they are after the write, merged: each overwrites the row stored. A
 *   change as it was received must be merged into the rows first (see `merge()`), and only the
 *   rows that merge altered written, or older registers would replace newer ones.
 * @param origins - The origins after the write, which hold one for every row in the change.
 */
export function buildChangeStatements(
  database: Database,
  change: Change,
  origins: Origins,
  stored: StoredNode,
  now: Temporal.Instant,
): BatchItem<"sqlite">[] {
  const statements: BatchItem<"sqlite">[] = [];
  for (const row of change.activities) {
    const values = {
      ...writeOrigin(requireOrigin(origins.activities, row.id)),
      name: row.name.value,
      nameStamp: row.name.stamp,
      hue: row.hue.value,
      hueStamp: row.hue.stamp,
      shape: row.shape.value,
      shapeStamp: row.shape.stamp,
      mode: row.budget.value.mode,
      budgetMinutes: row.budget.value.minutes,
      days: row.budget.value.days,
      budgetStamp: row.budget.stamp,
      orderKey: row.order.value,
      orderStamp: row.order.stamp,
      isDeleted: row.existence.value.isDeleted,
      existenceStamp: row.existence.stamp,
    };
    statements.push(
      database
        .insert(activities)
        .values({ id: row.id, createdAt: now.toString(), ...values })
        .onConflictDoUpdate({ target: activities.id, set: values }),
    );
  }

  for (const row of change.blocks) {
    const values = {
      ...writeOrigin(requireOrigin(origins.blocks, row.id)),
      activityId: row.existence.value.activityId,
      isDeleted: row.existence.value.isDeleted,
      existenceStamp: row.existence.stamp,
      day: row.time.value.day,
      start: row.time.value.start,
      length: row.time.value.length,
      timeStamp: row.time.stamp,
    };
    statements.push(
      database
        .insert(blocks)
        .values({ id: row.id, ...values })
        .onConflictDoUpdate({ target: blocks.id, set: values }),
    );
  }

  if (change.settings !== null) {
    const values = {
      ...writeOrigin(origins.settings),
      dayStart: change.settings.dayHours.start.value,
      dayStartStamp: change.settings.dayHours.start.stamp,
      dayEnd: change.settings.dayHours.end.value,
      dayEndStamp: change.settings.dayHours.end.stamp,
      exampleLoadedAt: change.settings.exampleLoadedAt.value,
      exampleLoadedAtStamp: change.settings.exampleLoadedAt.stamp,
    };
    statements.push(
      database
        .insert(settings)
        .values({ id: SINGLE_ROW_ID, ...values })
        .onConflictDoUpdate({ target: settings.id, set: values }),
    );
  }

  for (const row of change.devices) {
    const values = {
      ...writeOrigin(requireOrigin(origins.devices, row.id)),
      relay: row.identity.value.relay,
      identityStamp: row.identity.stamp,
      name: row.name.value,
      nameStamp: row.name.stamp,
      status: row.membership.value.status,
      proof: row.membership.value.proof,
      membershipStamp: row.membership.stamp,
    };
    statements.push(
      database
        .insert(devices)
        .values({ id: row.id, ...values })
        .onConflictDoUpdate({ target: devices.id, set: values }),
    );
  }

  statements.push(
    database
      .insert(node)
      .values({ id: SINGLE_ROW_ID, ...stored })
      .onConflictDoUpdate({ target: node.id, set: stored }),
  );
  return statements;
}

/**
 * Writes one action on rows the caller just read, under the same lock (see `writeAction` below),
 * for an action that first decides from the rows whether to write at all.
 */
async function writeOnRows(
  database: Database,
  loaded: Awaited<ReturnType<typeof loadRows>>,
  makeChange: (rows: Rows, stamp: Stamp) => { rows: Rows; change: Change },
  now: Temporal.Instant,
  createNodeId: () => NodeId,
): Promise<Rows> {
  const nodeId = loaded.node?.nodeId ?? createNodeId();
  const stamp = issueNext(loaded.node?.clock ?? LOWEST, sanitizeTime(now), nodeId);
  if (stamp === undefined) throw new Error("This device's clock is at the latest stamp there is.");

  const counter = incrementChangeNumber(loaded.counter);
  if (counter === "out-of-range") throw new Error("This device's counter is at its highest.");

  const made = makeChange(loaded.rows, stamp);
  const origins = noteAction(loaded.rows, made.rows, loaded.origins, counter);
  await runBatch(
    database,
    buildChangeStatements(database, made.change, origins, { nodeId, clock: stamp, counter }, now),
  );
  return made.rows;
}

/**
 * Writes one action through the rows (see Storage in docs/spec/merge.md): reads the rows and the
 * node, stamps what the action changed with the node's next stamp, numbers the write with the
 * counter's next value, and writes the touched rows, their origins, the clock and the counter in
 * one batch. The read and the write are two calls, so the caller makes sure no other save runs in
 * between, as the database store does with a lock.
 *
 * @param makeChange - The action, made on the rows with its stamp (`make` or `setDevice` in
 *   src/merge/change.ts).
 * @param now - When the action happened (see "One action, one `now`" in
 *   docs/guidelines/principles.md).
 * @param createNodeId - Makes this browser's node id, on the first save.
 * @returns The rows after the action.
 * @throws {Error} When the node's clock is at the latest stamp there is, or its counter at the
 *   highest number, which only a broken device brings it to: the action can't be stamped, and the
 *   caller reports the failed save.
 */
async function writeAction(
  database: Database,
  makeChange: (rows: Rows, stamp: Stamp) => { rows: Rows; change: Change },
  now: Temporal.Instant,
  createNodeId: () => NodeId,
): Promise<Rows> {
  return writeOnRows(database, await loadRows(database), makeChange, now, createNodeId);
}

/**
 * Saves one user action through the rows (see `writeAction`).
 *
 * @param database - The database, through the leader tab or directly.
 * @param update - The action: it gets the plan the rows show and gives back the plan after.
 * @returns The plan the rows show after the action.
 */
export async function saveAction(
  database: Database,
  update: (before: Plan) => Plan,
  now: Temporal.Instant,
  createNodeId: () => NodeId,
): Promise<Plan> {
  const rows = await writeAction(
    database,
    (held, stamp) => make(held, update, stamp),
    now,
    createNodeId,
  );
  return readPlan(rows);
}

/**
 * Adds a device to the device list, such as this device joining it, through the rows like any
 * other action (see `writeOnRows`): the device's row goes to every other device as a change.
 * Deciding and writing read the rows once, so the caller's lock covers both.
 *
 * @param device - The device's values.
 * @returns "listed" when the list has the device already, which leaves its row as it is.
 */
export async function addDevice(
  database: Database,
  device: DeviceValues,
  now: Temporal.Instant,
  createNodeId: () => NodeId,
): Promise<"listed" | "added"> {
  const loaded = await loadRows(database);
  if (loaded.rows.devices.has(device.id)) return "listed";

  await writeOnRows(
    database,
    loaded,
    (held, stamp) => setDevice(held, device, stamp),
    now,
    createNodeId,
  );
  return "added";
}

/**
 * Removes a device from the device list, through the rows like any other action (see
 * `writeOnRows`): its row stays, saying it's removed, so every device that merges it stops letting
 * the device connect (see Removing a device in docs/spec/self-service.md). Deciding and writing read
 * the rows once, so the caller's lock covers both.
 *
 * @param device - The key of the device to remove.
 * @returns "removed", also for a device that was removed already, which writes nothing, or
 *   "unlisted" for a device the list doesn't hold.
 */
export async function removeDevice(
  database: Database,
  device: DeviceKey,
  now: Temporal.Instant,
  createNodeId: () => NodeId,
): Promise<"removed" | "unlisted"> {
  const loaded = await loadRows(database);
  const held = loaded.rows.devices.get(device);
  if (held === undefined) return "unlisted";

  if (held.membership.value.status === "removed") return "removed";

  const removed: DeviceValues = {
    id: held.id,
    identity: held.identity.value,
    name: held.name.value,
    membership: { status: "removed", proof: null },
  };
  await writeOnRows(
    database,
    loaded,
    (rows, stamp) => setDevice(rows, removed, stamp),
    now,
    createNodeId,
  );
  return "removed";
}

/**
 * Gives an imported database's node a new id, the later of two clocks and a counter above both
 * (see Export and import in docs/spec/merge.md). With the file's id, two browsers that imported
 * the same file would issue stamps under one id, and two different values could get the same
 * stamp. With the earlier clock, this browser's next stamp could be earlier than one it issued
 * before the import.
 *
 * The import replaces this browser's rows, so every row counts as changed here, at the new
 * counter, and every other device gets them all: one that had this browser's changes up to its old
 * counter, or the file's, would otherwise miss rows the import brought. The file's progress was
 * another device's, so it goes, also from a file without a node, which a crafted one can be.
 *
 * @param database - The imported database, migrated.
 * @param before - This browser's clock and counter before the import, or undefined before its
 *   first save.
 * @param nodeId - The new id.
 * @returns The node it wrote.
 * @throws {Error} When the counter is at its highest, which only a broken device brings it to.
 */
export async function renewNode(
  database: Database,
  before: { clock: Stamp; counter: ChangeNumber } | undefined,
  nodeId: NodeId,
): Promise<StoredNode> {
  const imported = await loadRows(database);
  const counter = incrementChangeNumber(findHigher(before?.counter ?? NO_CHANGE, imported.counter));
  if (counter === "out-of-range") throw new Error("This device's counter is at its highest.");

  const renewed = {
    nodeId,
    clock: advance(before?.clock ?? LOWEST, imported.node?.clock ?? LOWEST),
    counter,
  };
  const origin = writeOrigin({ counter, sender: null });
  await database.batch([
    database
      .insert(node)
      .values({ id: SINGLE_ROW_ID, ...renewed })
      .onConflictDoUpdate({ target: node.id, set: renewed }),
    database.update(activities).set(origin),
    database.update(blocks).set(origin),
    database.update(settings).set(origin),
    database.update(devices).set(origin),
    database.delete(progress),
  ]);
  return renewed;
}

/**
 * Saves what a merge of another device's rows changed (see Storage in docs/spec/merge.md): the
 * merged rows with their origins, the counter the merge took, and the clock moved on to the latest
 * stamp it saw, in one batch. Like an action's save, the caller holds the save lock from reading
 * the rows the merge was made on until this has written, so no save lands in between.
 *
 * @param merged - What the state machine merged (`persist-merge` in src/sync/protocol.ts): only the
 *   rows the merge changed, as they are after it, their origins, the counter and the latest stamp
 *   in what arrived.
 * @param now - When the rows arrived, which a new activity's row is created at.
 * @param createNodeId - Makes this browser's node id, when nothing was saved here before.
 */
export async function saveMerge(
  database: Database,
  merged: {
    readonly written: Change;
    readonly origins: Origins;
    readonly counter: ChangeNumber;
    readonly latestStamp: Stamp;
  },
  now: Temporal.Instant,
  createNodeId: () => NodeId,
): Promise<"saved"> {
  const stored = await loadNode(database);
  await runBatch(
    database,
    buildChangeStatements(
      database,
      merged.written,
      merged.origins,
      {
        nodeId: stored?.nodeId ?? createNodeId(),
        clock: advance(stored?.clock ?? LOWEST, merged.latestStamp),
        counter: findHigher(stored?.counter ?? NO_CHANGE, merged.counter),
      },
      now,
    ),
  );

  return "saved";
}

/** How far this device and each other one have each other's changes, by the other's key. */
export async function loadProgress(database: Database): Promise<Map<DeviceKey, PeerProgress>> {
  const records = await database.select().from(progress);
  return new Map(
    records
      .values()
      .map((record) => [
        record.deviceId,
        { received: record.received, delivered: record.delivered },
      ]),
  );
}

/** Saves how far this device and another one have each other's changes. */
export async function saveProgress(
  database: Database,
  device: DeviceKey,
  peer: PeerProgress,
): Promise<"saved"> {
  const values = { received: peer.received, delivered: peer.delivered };
  await database
    .insert(progress)
    .values({ deviceId: device, ...values })
    .onConflictDoUpdate({ target: progress.deviceId, set: values });
  return "saved";
}

/**
 * Drops, without deletion markers, what doesn't carry over into a group this device joins (see
 * Joining in docs/spec/sync.md), or past the group it was removed from (see Removing a device in
 * docs/spec/self-service.md): always the device list and what this device knew of the others'
 * progress, which belong to a group it was in before, if any; and the plan's rows too, when it
 * takes the group's plan instead of its own. Markers would delete those rows on every device of
 * the group; dropped like this, they're simply gone here, and the group's arrive. The node, its
 * clock and its counter stay, so nothing this device stamps later goes back in time.
 *
 * @param isPlanDropped - Whether the plan's rows go too.
 */
export async function dropRows(database: Database, isPlanDropped: boolean): Promise<"dropped"> {
  const always = [database.delete(devices), database.delete(progress)];
  // Blocks first: each refers to its activity.
  const plan = isPlanDropped
    ? [database.delete(blocks), database.delete(activities), database.delete(settings)]
    : [];
  await runBatch(database, [...plan, ...always]);
  return "dropped";
}

/**
 * Deletes deletion markers that every other device of the group has (see Deletion markers in
 * docs/spec/self-service.md), as the sync engine found them on the rows as stored. Only rows that
 * are still deleted go, blocks first, since each refers to its activity. The counter and the clock
 * stay: dropping a marker isn't a change any device has to fetch.
 */
export async function dropMarkers(database: Database, markers: Droppable): Promise<"dropped"> {
  const statements: BatchItem<"sqlite">[] = [];
  if (markers.blocks.length > 0) {
    statements.push(
      database
        .delete(blocks)
        .where(and(inArray(blocks.id, [...markers.blocks]), eq(blocks.isDeleted, true))),
    );
  }

  if (markers.activities.length > 0) {
    statements.push(
      database
        .delete(activities)
        .where(
          and(inArray(activities.id, [...markers.activities]), eq(activities.isDeleted, true)),
        ),
    );
  }

  await runBatch(database, statements);
  return "dropped";
}
