import { sql, type SQL } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";

import {
  MAX_DEVICE_NAME_CHARACTERS,
  MAX_RELAY_CHARACTERS,
  MEMBERSHIP_STATUSES,
  type DeviceKey,
  type DeviceName,
  type MembershipStatus,
  type Relay,
} from "../device/index.ts";
import type { OrderKey } from "../merge/order.ts";
import type { NodeId, Stamp } from "../merge/stamp/index.ts";
import { MAX_NAME_CHARACTERS, type ActivityName } from "../plan/activity/name.ts";
import {
  DAY,
  MAX_LENGTH,
  SLOT,
  WEEK,
  type BudgetMinutes,
  type DayCount,
  type Hour,
  type Length,
} from "../plan/time.ts";
import { type Hue, type Shape } from "../plan/activity/look.ts";
import type { ChangeNumber } from "../sync/origin.ts";
import { type DayIndex, type DayMinute } from "../plan/day.ts";
import { type ActivityId } from "../plan/activity/id.ts";
import { type BlockId } from "../plan/block/id.ts";
import { PALETTE, SHAPES } from "../plan/activity/library.ts";

// The columns hold the plan's branded values, and CHECK constraints enforce the same rules as their
// sanitizers (see docs/spec/data-model.md), so nothing that skipped the types can be stored.

/** A constant as SQL text. Constraints are DDL, which can't take parameters. */
const quote = (value: number | string): string =>
  typeof value === "number" ? String(value) : `'${value.replaceAll("'", "''")}'`;
const formatLiteral = (value: number | string): SQL => sql.raw(quote(value));
const formatList = (values: readonly (number | string)[]): SQL =>
  sql.raw(values.map((value) => quote(value)).join(", "));

const isBetween = (column: AnySQLiteColumn, low: number, high: number): SQL =>
  sql`${column} BETWEEN ${formatLiteral(low)} AND ${formatLiteral(high)}`;
const isSlotMultiple = (column: AnySQLiteColumn): SQL =>
  sql`${column} % ${formatLiteral(SLOT)} = 0`;
const isIdLength = (column: AnySQLiteColumn): SQL => sql`length(${column}) BETWEEN 1 AND 40`;

/** Text of letters and digits only. GLOB is case-sensitive, so the classes are exact. */
const isAlphanumeric = (column: AnySQLiteColumn): SQL => sql`${column} NOT GLOB '*[^0-9A-Za-z]*'`;

/**
 * A stamp's text form: 13 digits, a hyphen, 6 digits, a hyphen and a node id of 1 to 40 letters and
 * digits, or the lowest stamp, whose node id is empty (see merge/stamp/index.ts).
 */
const STAMP_PATTERN = sql.raw(`'${"[0-9]".repeat(13)}-${"[0-9]".repeat(6)}-?*'`);
const isStamp = (column: AnySQLiteColumn): SQL =>
  sql`(${column} = '0000000000000-000000-' OR (${column} GLOB ${STAMP_PATTERN} AND length(${column}) <= 61 AND substr(${column}, 22) NOT GLOB '*[^0-9A-Za-z]*'))`;

/** A stamp column, for the register it's named after (see Registers in docs/spec/merge.md). */
const createStampColumn = (name: string) => text(name).$type<Stamp>().notNull();

/**
 * A `CHECK` on the form of each stamp column of a table.
 *
 * @param table - The table's name, which starts each constraint's name.
 * @param columns - The stamp columns, by the name the constraint ends in.
 */
const checkStamps = (table: string, columns: Record<string, AnySQLiteColumn>) =>
  Object.entries(columns).map(([name, column]) => check(`${table}_${name}`, isStamp(column)));

/** An order key: 1 to 100 letters and digits, not ending in "0" (see merge/order.ts). */
const isOrderKey = (column: AnySQLiteColumn): SQL =>
  sql`length(${column}) BETWEEN 1 AND 100 AND ${isAlphanumeric(column)} AND ${column} NOT GLOB '*0'`;

/** A boolean, which a STRICT table keeps as the integer 0 or 1. */
const isBoolean = (column: AnySQLiteColumn): SQL => sql`${column} IN (0, 1)`;

/** A device's key: 64 lowercase hexadecimal digits (see device/index.ts). */
const isDeviceKey = (column: AnySQLiteColumn): SQL =>
  sql`length(${column}) = 64 AND ${column} NOT GLOB '*[^0-9a-f]*'`;

/** A value of a device's counter: a whole number from 0 (see sync/origin.ts). */
const createChangeNumberColumn = (name: string) => integer(name).$type<ChangeNumber>().notNull();

/**
 * Where a row's last change came from (see What a device keeps for syncing in
 * docs/spec/self-service.md): the counter's value when it was written here, and the device that
 * sent it, or null for this device's own. These are this device's alone, and never sent.
 */
const createOriginColumns = () => ({
  changedAt: createChangeNumberColumn("changed_at"),
  changedBy: text("changed_by").$type<DeviceKey>(),
});

/**
 * The `CHECK`s on a table's origin columns.
 *
 * @param table - The table's name, which starts each constraint's name.
 */
const checkOrigin = (
  table: string,
  // oxlint-disable-next-line week-budget-planner/no-shared-prefix -- Drizzle's names for the columns changed_at and changed_by, which the repository reads into an Origin.
  columns: { changedAt: AnySQLiteColumn; changedBy: AnySQLiteColumn },
) => [
  check(`${table}_changed_at`, sql`${columns.changedAt} >= 0`),
  check(
    `${table}_changed_by`,
    sql`${columns.changedBy} IS NULL OR (${isDeviceKey(columns.changedBy)})`,
  ),
];

/**
 * Every activity's row, deleted ones too, as deletion markers (see Storage in docs/spec/merge.md).
 * Each register's value sits beside its stamp; the budget's three fields share one. Times and
 * budgets are integer minutes. The list is sorted by `order_key`, then `id`.
 */
export const activities = sqliteTable(
  "activities",
  {
    id: text().$type<ActivityId>().primaryKey(),
    name: text().$type<ActivityName>().notNull(),
    nameStamp: createStampColumn("name_stamp"),
    hue: integer().$type<Hue>().notNull(),
    hueStamp: createStampColumn("hue_stamp"),
    shape: text().$type<Shape>().notNull(),
    shapeStamp: createStampColumn("shape_stamp"),
    mode: text({ enum: ["week", "day"] }).notNull(),
    budgetMinutes: integer("budget_minutes").$type<BudgetMinutes>().notNull(),
    days: integer().$type<DayCount>().notNull(),
    budgetStamp: createStampColumn("budget_stamp"),
    orderKey: text("order_key").$type<OrderKey>().notNull(),
    orderStamp: createStampColumn("order_stamp"),
    isDeleted: integer("is_deleted", { mode: "boolean" }).notNull(),
    existenceStamp: createStampColumn("existence_stamp"),
    createdAt: text("created_at").notNull(),
    ...createOriginColumns(),
  },
  (table) => [
    ...checkOrigin("activities", table),
    ...checkStamps("activities", {
      name_stamp: table.nameStamp,
      hue_stamp: table.hueStamp,
      shape_stamp: table.shapeStamp,
      budget_stamp: table.budgetStamp,
      order_stamp: table.orderStamp,
      existence_stamp: table.existenceStamp,
    }),
    check("activities_order_key", isOrderKey(table.orderKey)),
    check("activities_is_deleted", isBoolean(table.isDeleted)),
    check("activities_id", isIdLength(table.id)),
    check(
      "activities_name",
      sql`length(${table.name}) BETWEEN 1 AND ${formatLiteral(MAX_NAME_CHARACTERS)}`,
    ),
    check(
      "activities_hue",
      sql`${table.hue} IN (${formatList(PALETTE.map((color) => color.hue))})`,
    ),
    check("activities_shape", sql`${table.shape} IN (${formatList(SHAPES)})`),
    check("activities_mode", sql`${table.mode} IN ('week', 'day')`),
    check(
      "activities_budget_minutes",
      // Spelled out with AND and OR: a STRICT table refuses a CASE here, whose type it can't tell.
      sql`${isSlotMultiple(table.budgetMinutes)} AND ${table.budgetMinutes} >= ${formatLiteral(SLOT)} AND ((${table.mode} = 'day' AND ${table.budgetMinutes} <= ${formatLiteral(DAY)}) OR (${table.mode} = 'week' AND ${table.budgetMinutes} <= ${formatLiteral(WEEK)}))`,
    ),
    check("activities_days", isBetween(table.days, 1, 7)),
  ],
);

/**
 * Every block's row, deleted ones too. A block's activity is set when it's added and never
 * changes, and the activity's row stays when it's deleted, so the foreign key always holds.
 */
export const blocks = sqliteTable(
  "blocks",
  {
    id: text().$type<BlockId>().primaryKey(),
    activityId: text("activity_id")
      .$type<ActivityId>()
      .notNull()
      .references(() => activities.id),
    isDeleted: integer("is_deleted", { mode: "boolean" }).notNull(),
    existenceStamp: createStampColumn("existence_stamp"),
    day: integer().$type<DayIndex>().notNull(),
    start: integer().$type<DayMinute>().notNull(),
    length: integer().$type<Length>().notNull(),
    timeStamp: createStampColumn("time_stamp"),
    ...createOriginColumns(),
  },
  (table) => [
    ...checkOrigin("blocks", table),
    ...checkStamps("blocks", {
      existence_stamp: table.existenceStamp,
      time_stamp: table.timeStamp,
    }),
    check("blocks_is_deleted", isBoolean(table.isDeleted)),
    index("blocks_activity_id").on(table.activityId),
    check("blocks_id", isIdLength(table.id)),
    check("blocks_day", isBetween(table.day, 0, 6)),
    check(
      "blocks_start",
      sql`${isBetween(table.start, 0, DAY - SLOT)} AND ${isSlotMultiple(table.start)}`,
    ),
    check(
      "blocks_length",
      sql`${isBetween(table.length, SLOT, MAX_LENGTH)} AND ${isSlotMultiple(table.length)}`,
    ),
  ],
);

/** A single row (id 1) with the week's settings. */
export const settings = sqliteTable(
  "settings",
  {
    id: integer().primaryKey(),
    dayStart: integer("day_start").$type<Hour>().notNull(),
    dayStartStamp: createStampColumn("day_start_stamp"),
    dayEnd: integer("day_end").$type<Hour>().notNull(),
    dayEndStamp: createStampColumn("day_end_stamp"),
    /** When the example week was loaded (ISO 8601, UTC), null when there is none. */
    exampleLoadedAt: text("example_loaded_at"),
    exampleLoadedAtStamp: createStampColumn("example_loaded_at_stamp"),
    ...createOriginColumns(),
  },
  (table) => [
    ...checkOrigin("settings", table),
    ...checkStamps("settings", {
      day_start_stamp: table.dayStartStamp,
      day_end_stamp: table.dayEndStamp,
      example_loaded_at_stamp: table.exampleLoadedAtStamp,
    }),
    check("settings_day_start", isBetween(table.dayStart, 0, 12)),
    check("settings_day_end", isBetween(table.dayEnd, 13, 24)),
  ],
);

/**
 * The group's device list, one row per device, removed ones too (see The device list in
 * docs/spec/self-service.md). The key is the row's id; the relay is set when the device is added
 * and never changes. A membership's proof is always null until the passkey guard comes.
 */
export const devices = sqliteTable(
  "devices",
  {
    id: text().$type<DeviceKey>().primaryKey(),
    relay: text().$type<Relay>().notNull(),
    identityStamp: createStampColumn("identity_stamp"),
    name: text().$type<DeviceName>().notNull(),
    nameStamp: createStampColumn("name_stamp"),
    status: text().$type<MembershipStatus>().notNull(),
    proof: text().$type<null>(),
    membershipStamp: createStampColumn("membership_stamp"),
    ...createOriginColumns(),
  },
  (table) => [
    ...checkStamps("devices", {
      identity_stamp: table.identityStamp,
      name_stamp: table.nameStamp,
      membership_stamp: table.membershipStamp,
    }),
    ...checkOrigin("devices", table),
    check("devices_id", isDeviceKey(table.id)),
    check(
      "devices_relay",
      sql`length(${table.relay}) BETWEEN 1 AND ${formatLiteral(MAX_RELAY_CHARACTERS)} AND (${table.relay} GLOB 'https://*' OR ${table.relay} GLOB 'http://*')`,
    ),
    check(
      "devices_name",
      sql`length(${table.name}) BETWEEN 1 AND ${formatLiteral(MAX_DEVICE_NAME_CHARACTERS)}`,
    ),
    check("devices_status", sql`${table.status} IN (${formatList(MEMBERSHIP_STATUSES)})`),
    check("devices_proof", sql`${table.proof} IS NULL`),
  ],
);

/**
 * How far this device and each other device have each other's changes (see What a device keeps for
 * syncing in docs/spec/self-service.md): `received` is the other's counter up to which this device
 * has merged its changes, and `delivered` this device's counter up to which the other said it has
 * them. This device's alone, and never sent; a device without a row has nothing of the other's.
 */
export const progress = sqliteTable(
  "progress",
  {
    deviceId: text("device_id").$type<DeviceKey>().primaryKey(),
    received: createChangeNumberColumn("received"),
    delivered: createChangeNumberColumn("delivered"),
  },
  (table) => [
    check("progress_device_id", isDeviceKey(table.deviceId)),
    check("progress_received", sql`${table.received} >= 0`),
    check("progress_delivered", sql`${table.delivered} >= 0`),
  ],
);

/**
 * A single row (id 1) with this browser's node: its id in the stamps it issues, its clock, the
 * latest stamp it has issued or merged (see Stamps and the clock in docs/spec/merge.md), and its
 * counter, the number of its latest write (see What a device keeps for syncing in
 * docs/spec/self-service.md). Made by the first save after the database opens without one.
 */
export const node = sqliteTable(
  "node",
  {
    id: integer().primaryKey(),
    nodeId: text("node_id").$type<NodeId>().notNull(),
    clock: createStampColumn("clock"),
    counter: createChangeNumberColumn("counter"),
  },
  (table) => [
    check("node_counter", sql`${table.counter} >= 0`),
    check(
      "node_node_id",
      sql`length(${table.nodeId}) BETWEEN 1 AND 40 AND ${isAlphanumeric(table.nodeId)}`,
    ),
    ...checkStamps("node", { clock: table.clock }),
  ],
);
