// Dropping deletion markers (see Deletion markers in docs/spec/self-service.md): a marker goes once
// every other device on the list has said it has this device's changes up to the marker's, so no
// device can still hold the row unmarked and bring it back. No clock is involved. Pure, like the
// merge.
import type { DeviceKey } from "../device/index.ts";
import type { Rows } from "../merge/index.ts";
import type { ActivityId } from "../plan/activity/id.ts";
import type { BlockId } from "../plan/block/id.ts";
import { NO_CHANGE, type ChangeNumber, type Origins } from "./origin.ts";

/** The markers that may go, by their rows' ids. */
export type Droppable = {
  readonly activities: readonly ActivityId[];
  readonly blocks: readonly BlockId[];
};

/** What deciding which markers may go needs of a device's state. */
type Held = {
  readonly self: DeviceKey;
  readonly rows: Rows;
  readonly origins: Origins;
  readonly counter: ChangeNumber;
  /**
   * How far each other device has this one's changes. Only a `Have` may raise it: a device's
   * `Have` reaches this one after every row it sent before, its device list among them, so a device
   * added that this one doesn't know about yet is on the list by then (see `handleHello` in
   * ./protocol.ts).
   */
  readonly progress: ReadonlyMap<DeviceKey, { readonly delivered: ChangeNumber }>;
  /** The device this one joined through, which counts as in the group until the list holds it. */
  readonly sponsor?: DeviceKey;
};

/** Nothing may go. */
const NOTHING: Droppable = { activities: [], blocks: [] };

const findLower = (first: ChangeNumber, second: ChangeNumber): ChangeNumber =>
  first < second ? first : second;

/**
 * How far every other device in the group has this device's changes: the lowest of them, or this
 * device's own counter when it's alone. Undefined while this device can't tell who is in the group:
 * before its own row is on the list, as after joining, or while the device it joined through isn't.
 * A removed device doesn't count. A temporary one does while it's on the list, since it may hold a
 * row unmarked as well as any other.
 */
function findConfirmed(held: Held): ChangeNumber | undefined {
  const own = held.rows.devices.get(held.self);
  if (own === undefined || own.membership.value.status === "removed") return undefined;

  if (held.sponsor !== undefined && !held.rows.devices.has(held.sponsor)) return undefined;

  let confirmed = held.counter;
  for (const [device, row] of held.rows.devices) {
    if (device === held.self || row.membership.value.status === "removed") continue;

    confirmed = findLower(confirmed, held.progress.get(device)?.delivered ?? NO_CHANGE);
  }

  return confirmed;
}

/**
 * The markers every other device in the group has: deleted rows whose last change here is no later
 * than what each has confirmed. An activity's marker also waits for every block that points at it,
 * deleted or not, since a block is never without its activity's row (a change sends it along, and
 * the database's foreign key holds it).
 */
export function findDroppable(held: Held): Droppable {
  const confirmed = findConfirmed(held);
  if (confirmed === undefined) return NOTHING;

  const isConfirmed = (counter: ChangeNumber | undefined): boolean =>
    counter !== undefined && counter <= confirmed;

  const blocks: BlockId[] = [];
  const kept = new Set<ActivityId>();
  for (const [id, row] of held.rows.blocks) {
    const isDroppable =
      row.existence.value.isDeleted && isConfirmed(held.origins.blocks.get(id)?.counter);
    if (isDroppable) {
      blocks.push(id);
      continue;
    }

    kept.add(row.existence.value.activityId);
  }

  const activities: ActivityId[] = [];
  for (const [id, row] of held.rows.activities) {
    const isDroppable =
      row.existence.value.isDeleted &&
      !kept.has(id) &&
      isConfirmed(held.origins.activities.get(id)?.counter);
    if (isDroppable) activities.push(id);
  }

  return { activities: activities.toSorted(), blocks: blocks.toSorted() };
}

/** Whether no marker may go. */
export const isNothing = (droppable: Droppable): boolean =>
  droppable.activities.length === 0 && droppable.blocks.length === 0;

/** A map without the given keys. */
function leaveOut<Key, Value>(map: ReadonlyMap<Key, Value>, keys: readonly Key[]): Map<Key, Value> {
  const left = new Map(map);
  for (const key of keys) left.delete(key);

  return left;
}

/** The rows and their origins without the markers that go. Nothing else changes, the counter neither. */
export function drop(
  held: { readonly rows: Rows; readonly origins: Origins },
  droppable: Droppable,
): { rows: Rows; origins: Origins } {
  return {
    rows: {
      ...held.rows,
      activities: leaveOut(held.rows.activities, droppable.activities),
      blocks: leaveOut(held.rows.blocks, droppable.blocks),
    },
    origins: {
      ...held.origins,
      activities: leaveOut(held.origins.activities, droppable.activities),
      blocks: leaveOut(held.origins.blocks, droppable.blocks),
    },
  };
}
