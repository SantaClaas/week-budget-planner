import { describe, expect, it } from "vitest";

import { createEmptyPlan, type Plan } from "../plan/index.ts";
import * as activityList from "../plan/activity/list.ts";
import { createActivity, createBlock } from "../plan/test-data.ts";
import { make, setDevice } from "./change.ts";
import { convertPlan, merge, readPlan, takeSnapshot, type Rows } from "./index.ts";
import { LOWEST } from "./stamp/index.ts";
import { createDevice, createStamp, requireValue } from "./test-data.ts";
import { parseDeviceName, parseRelay } from "../device/index.ts";
import { sanitizeStart as sanitizeDayStart } from "../plan/day-hours.ts";

const work = createActivity({ id: "work", name: "Work" });
const gym = createActivity({ id: "gym", name: "Gym", hue: 152, shape: "arch" });
const yoga = createActivity({ id: "yoga", name: "Yoga", hue: 305, shape: "heart" });
const plan: Plan = {
  ...createEmptyPlan(),
  activities: [work, gym, yoga],
  blocks: [
    createBlock({ id: "1", activityId: "work" }),
    createBlock({ id: "2", activityId: "gym" }),
    createBlock({ id: "3", activityId: "gym", day: 2 }),
  ],
};
const rows = convertPlan(plan);
const stamp = createStamp(1_763_200_000_000, 0, "me");

/** Makes the change from the plan the rows show to what `perform` turns it into. */
function act(held: Rows, perform: (shown: Plan) => Plan, at = stamp) {
  return make(held, perform, at);
}

/** Every register of a row with the stamp it has, by name. */
const listStamps = (row: object | undefined): Record<string, string> =>
  Object.fromEntries(
    Object.entries(row ?? {}).flatMap(([name, field]: [string, unknown]) =>
      typeof field === "object" && field !== null && "stamp" in field
        ? [[name, String(field.stamp)]]
        : [],
    ),
  );

/** The plan with the block `id` moved to midnight. */
const moveToMidnight = (shown: Plan, id: string): Plan => ({
  ...shown,
  blocks: shown.blocks.map((block) =>
    block.id === id ? { ...block, start: createBlock({ start: 0 }).start } : block,
  ),
});

describe("making a change", () => {
  it("changes nothing when the action changed nothing", () => {
    const made = act(rows, (shown) => shown);
    expect(made.change).toEqual({
      version: 1,
      activities: [],
      blocks: [],
      settings: null,
      devices: [],
    });
    expect(takeSnapshot(made.rows)).toEqual(takeSnapshot(rows));
  });

  it("gives a new activity every register, and a key after the last", () => {
    const made = act(rows, (shown) =>
      activityList.add(shown, createActivity({ id: "read", name: "Read" })),
    );
    const [row] = made.change.activities;
    expect(made.change.activities).toHaveLength(1);
    expect(Object.values(listStamps(row))).toEqual(Array.from({ length: 6 }, () => stamp));
    expect(readPlan(made.rows).activities.map((activity) => activity.id)).toEqual([
      "work",
      "gym",
      "yoga",
      "read",
    ]);
  });

  it("stamps only the register a rename changed, and sends the row whole", () => {
    const made = act(rows, (shown) => {
      const { id: _, ...values } = gym;
      return activityList.update(shown, gym.id, {
        ...values,
        name: createActivity({ name: "Climbing" }).name,
      });
    });
    expect(made.change.activities).toHaveLength(1);
    expect(made.change.blocks).toEqual([]);
    expect(listStamps(made.change.activities[0])).toEqual({
      name: stamp,
      hue: LOWEST,
      shape: LOWEST,
      budget: LOWEST,
      order: LOWEST,
      existence: LOWEST,
    });
  });

  it("stamps the whole budget when one of its fields changed", () => {
    const made = act(rows, (shown) => {
      const { id: _, ...values } = work;
      return activityList.update(shown, work.id, {
        ...values,
        days: createActivity({ days: 3 }).days,
      });
    });
    expect(listStamps(made.change.activities[0])).toMatchObject({ budget: stamp, name: LOWEST });
  });

  it("leaves two equal order keys alone when the action doesn't change the order", () => {
    const workRow = requireValue(rows.activities.get(work.id), "row for work");
    const gymRow = requireValue(rows.activities.get(gym.id), "row for the gym");
    const tied: Rows = {
      ...rows,
      activities: new Map([...rows.activities, [gym.id, { ...gymRow, order: workRow.order }]]),
    };
    const made = act(tied, (shown) => ({
      ...shown,
      dayHours: { ...shown.dayHours, start: sanitizeDayStart(6) },
    }));
    expect(made.change.activities).toEqual([]);
    const deleted = act(tied, (shown) => activityList.remove(shown, yoga.id).plan);
    expect(deleted.change.activities.map((row) => row.id)).toEqual(["yoga"]);
  });

  it("gives one activity moved in the list the only new order key", () => {
    const made = act(rows, (shown) => activityList.move(shown, yoga.id, 0));
    expect(made.change.activities.map((row) => row.id)).toEqual(["yoga"]);
    expect(listStamps(made.change.activities[0])).toMatchObject({ order: stamp, name: LOWEST });
    expect(readPlan(made.rows).activities.map((activity) => activity.id)).toEqual([
      "yoga",
      "work",
      "gym",
    ]);
  });

  it("marks a deleted activity and its blocks deleted, without removing their rows", () => {
    const made = act(rows, (shown) => activityList.remove(shown, gym.id).plan);
    expect(made.change.activities.map((row) => row.id)).toEqual(["gym"]);
    expect(made.change.activities[0]?.existence).toEqual({ value: { isDeleted: true }, stamp });
    expect(made.change.blocks.map((row) => [row.id, row.existence.value.isDeleted])).toEqual([
      ["2", true],
      ["3", true],
    ]);
    expect(made.rows.activities.size).toBe(3);
    expect(made.rows.blocks.size).toBe(3);
    expect(readPlan(made.rows).activities.map((activity) => activity.id)).toEqual(["work", "yoga"]);
  });

  it("writes the existence again when a deleted activity comes back, and nothing else", () => {
    const deleted = act(rows, (shown) => activityList.remove(shown, gym.id).plan);
    const later = createStamp(1_763_200_000_001, 0, "me");
    const undone = act(deleted.rows, () => plan, later);
    const [row] = undone.change.activities;
    expect(listStamps(row)).toEqual({
      name: LOWEST,
      hue: LOWEST,
      shape: LOWEST,
      budget: LOWEST,
      order: LOWEST,
      existence: later,
    });
    expect(undone.change.blocks.map((block) => listStamps(block))).toEqual([
      { time: LOWEST, existence: later },
      { time: LOWEST, existence: later },
    ]);
    expect(readPlan(undone.rows)).toEqual(readPlan(rows));
  });

  it("writes the values of the plan after for an activity that comes back changed", () => {
    const deleted = act(rows, (shown) => activityList.remove(shown, gym.id).plan);
    const later = createStamp(1_763_200_000_001, 0, "me");
    const renamed = { ...gym, name: createActivity({ name: "Climbing" }).name };
    const back = act(deleted.rows, (shown) => activityList.add(shown, renamed), later);
    expect(listStamps(back.change.activities[0])).toMatchObject({
      name: later,
      hue: LOWEST,
      existence: later,
    });
  });

  it("stamps a moved block's time, and sends its activity's row with it", () => {
    const made = act(rows, (shown) => moveToMidnight(shown, "1"));
    expect(made.change.blocks.map((block) => listStamps(block))).toEqual([
      { time: stamp, existence: LOWEST },
    ]);
    expect(made.change.activities.map((row) => row.id)).toEqual(["work"]);
    expect(Object.values(listStamps(made.change.activities[0]))).not.toContain(stamp);
  });

  it("gives a new block both registers", () => {
    const made = act(rows, (shown) => ({
      ...shown,
      blocks: [...shown.blocks, createBlock({ id: "4", activityId: "yoga" })],
    }));
    expect(made.change.blocks.map((block) => listStamps(block))).toEqual([
      { time: stamp, existence: stamp },
    ]);
    expect(made.change.blocks[0]?.existence.value).toEqual({
      activityId: "yoga",
      isDeleted: false,
    });
    expect(made.change.activities.map((row) => row.id)).toEqual(["yoga"]);
  });

  it("stamps only the settings that changed, and sends no activities", () => {
    const made = act(rows, (shown) => ({
      ...shown,
      dayHours: { ...shown.dayHours, start: sanitizeDayStart(6) },
    }));
    expect(made.change.activities).toEqual([]);
    const settings = requireValue(made.change.settings, "settings");
    expect(listStamps(settings.dayHours)).toEqual({ start: stamp, end: LOWEST });
    expect(settings.exampleLoadedAt.stamp).toBe(LOWEST);
  });

  it("gives back the rows its change merges into", () => {
    const made = act(rows, (shown) => ({
      ...activityList.move(activityList.remove(shown, work.id).plan, yoga.id, 0),
      exampleLoadedAt: "2026-11-15T10:00:00Z",
    }));
    expect(takeSnapshot(made.rows)).toEqual(takeSnapshot(merge(rows, made.change)));
  });

  it("refuses a block whose activity has no row", () => {
    const empty = convertPlan(createEmptyPlan());
    const after = { ...plan, activities: [], blocks: [createBlock()] };
    expect(() => make(empty, () => after, stamp)).toThrow(/no|Missing/u);
  });

  it("keeps a change another device made, merged since the tab last showed the plan", () => {
    // The tab shows the plan from before the rename; the rename arrives and is merged; then the
    // person resizes a block. The action is applied to the plan the rows show, rename included.
    const renamed = act(rows, (shown) =>
      activityList.update(shown, requireValue(shown.activities[0], "activity").id, {
        ...requireValue(shown.activities[0], "activity"),
        name: createActivity({ name: "Renamed" }).name,
      }),
    );
    const later = createStamp(1_763_200_000_001, 0, "me");
    const resized = act(
      renamed.rows,
      (shown) => ({
        ...shown,
        blocks: [
          {
            ...requireValue(shown.blocks[0], "block"),
            length: createBlock({ length: 120 }).length,
          },
          ...shown.blocks.slice(1),
        ],
      }),
      later,
    );
    expect(readPlan(resized.rows).activities[0]?.name).toBe("Renamed");
    expect(resized.change.activities.every((row) => row.name.stamp !== later)).toBe(true);
  });
});

describe("an action on the device list", () => {
  const laptop = createDevice("b", createStamp(1_763_100_000_000, 0, "phone"));
  const later = createStamp(1_763_300_000_000, 0, "me");
  const values = {
    id: laptop.id,
    identity: laptop.identity.value,
    name: laptop.name.value,
    membership: laptop.membership.value,
  };

  it("adds a device with every register stamped", () => {
    const { rows: written, change } = setDevice(rows, values, later);
    const row = written.devices.get(laptop.id);
    expect(change.devices).toEqual([row]);
    expect(listStamps(row)).toEqual({ identity: later, name: later, membership: later });
    expect(change.activities).toEqual([]);
    expect(change.settings).toBeNull();
  });

  it("stamps only what changed, and keeps the identity it was added with", () => {
    const held: Rows = { ...rows, devices: new Map([[laptop.id, laptop]]) };
    const removed = { status: "removed" as const, proof: null };
    // Another relay than the one it was added with, which the row doesn't take.
    const otherRelay = requireValue(parseRelay("https://other.example/"), "relay");
    expect(otherRelay).not.toBe(values.identity.relay);
    const { rows: written, change } = setDevice(
      held,
      { ...values, identity: { relay: otherRelay }, membership: removed },
      later,
    );
    const row = written.devices.get(laptop.id);
    expect(row?.membership).toEqual({ value: removed, stamp: later });
    expect(row?.name).toBe(laptop.name);
    expect(row?.identity).toBe(laptop.identity);
    expect(change.devices).toEqual([row]);
  });

  it("changes nothing when every value is the same", () => {
    const held: Rows = { ...rows, devices: new Map([[laptop.id, laptop]]) };
    const { rows: written, change } = setDevice(held, values, later);
    expect(change.devices).toEqual([]);
    expect(written.devices.get(laptop.id)).toBe(laptop);
  });

  it("renames a device", () => {
    const held: Rows = { ...rows, devices: new Map([[laptop.id, laptop]]) };
    const name = requireValue(parseDeviceName("Work laptop"), "name");
    const { rows: written } = setDevice(held, { ...values, name }, later);
    expect(written.devices.get(laptop.id)?.name).toEqual({ value: name, stamp: later });
  });
});
