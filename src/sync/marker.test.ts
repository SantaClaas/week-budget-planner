import { describe, expect, it } from "vitest";

import type { DeviceKey } from "../device/index.ts";
import { make } from "../merge/change.ts";
import { convertPlan, readPlan, type Rows } from "../merge/index.ts";
import type { DeviceRow } from "../merge/row.ts";
import { createDevice, createStamp, requireValue } from "../merge/test-data.ts";
import * as activityList from "../plan/activity/list.ts";
import * as blockList from "../plan/block/list.ts";
import { createEmptyPlan, type Plan } from "../plan/index.ts";
import { createActivity, createBlock } from "../plan/test-data.ts";
import { findDroppable, drop, isNothing } from "./marker.ts";
import {
  NO_CHANGE,
  createEmptyOrigins,
  noteAction,
  parseChangeNumber,
  type ChangeNumber,
  type Origins,
} from "./origin.ts";

function createCounter(value: number): ChangeNumber {
  const parsed = parseChangeNumber(value);
  if (parsed === "out-of-range") throw new Error(`Invalid test counter: ${String(value)}.`);

  return parsed;
}

const STAMP = createStamp(1_763_200_000_000, 0, "phone");
const phone = createDevice("a", STAMP);
const laptop = createDevice("b", STAMP);
const tablet = createDevice("c", STAMP);

const work = createActivity({ id: "work", name: "Work" });
const gym = createActivity({ id: "gym", name: "Gym" });
const workBlock = createBlock({ id: "1", activityId: "work" });
const gymBlock = createBlock({ id: "2", activityId: "gym" });

const plan: Plan = {
  ...createEmptyPlan(),
  activities: [work, gym],
  blocks: [workBlock, gymBlock],
};

/** A device's membership set to `status`. */
const setStatus = (row: DeviceRow, status: "member" | "removed" | "temporary"): DeviceRow => ({
  ...row,
  membership: { value: { status, proof: null }, stamp: row.membership.stamp },
});

/**
 * Rows with the plan written at counter 1 and the device list, then `perform` as an action at
 * counter 2, as the phone holds them.
 */
function createHeld(
  devices: readonly DeviceRow[],
  perform: (shown: Plan) => Plan,
): { rows: Rows; origins: Origins; counter: ChangeNumber } {
  const first: Rows = {
    ...convertPlan(plan),
    devices: new Map(devices.values().map((row) => [row.id, row])),
  };
  const firstOrigins = noteAction(
    convertPlan(createEmptyPlan()),
    first,
    createEmptyOrigins(),
    createCounter(1),
  );
  const made = make(first, perform, createStamp(1_763_200_000_100, 0, "phone"));
  return {
    rows: made.rows,
    origins: noteAction(first, made.rows, firstOrigins, createCounter(2)),
    counter: createCounter(2),
  };
}

const removeWork = (shown: Plan): Plan => activityList.remove(shown, work.id).plan;
const removeGymBlock = (shown: Plan): Plan => blockList.remove(shown, gymBlock.id);

const confirm = (
  entries: readonly (readonly [DeviceKey, number])[],
): Map<DeviceKey, { delivered: ChangeNumber }> =>
  new Map(entries.values().map(([key, value]) => [key, { delivered: createCounter(value) }]));

describe("dropping deletion markers", () => {
  it("drops every marker once each other device has confirmed the change that made it", () => {
    const held = createHeld([phone, laptop, tablet], removeWork);
    const progress = confirm([
      [laptop.id, 2],
      [tablet.id, 2],
    ]);

    expect(findDroppable({ ...held, self: phone.id, progress })).toEqual({
      activities: [work.id],
      blocks: [workBlock.id],
    });
  });

  it("keeps them while one device hasn't confirmed, or has never said", () => {
    const held = createHeld([phone, laptop, tablet], removeWork);

    const waiting = findDroppable({
      ...held,
      self: phone.id,
      progress: confirm([
        [laptop.id, 2],
        [tablet.id, 1],
      ]),
    });
    const silent = findDroppable({ ...held, self: phone.id, progress: confirm([[laptop.id, 2]]) });

    expect(isNothing(waiting)).toBe(true);
    expect(isNothing(silent)).toBe(true);
  });

  it("waits for the device that confirmed least, wherever it is on the list", () => {
    const held = createHeld([phone, laptop, tablet], removeWork);
    const progress = confirm([
      [laptop.id, 1],
      [tablet.id, 2],
    ]);

    expect(isNothing(findDroppable({ ...held, self: phone.id, progress }))).toBe(true);
  });

  it("drops an activity's marker that no block points at, alone", () => {
    const removeGym = (shown: Plan): Plan => activityList.remove(shown, gym.id).plan;
    const held = createHeld([phone], (shown) => removeGym(removeGymBlock(shown)));
    const blocks = drop(held, { activities: [], blocks: [gymBlock.id] });
    const markers = findDroppable({ ...held, ...blocks, self: phone.id, progress: new Map() });

    expect(markers).toEqual({ activities: [gym.id], blocks: [] });
    expect(isNothing(markers)).toBe(false);
  });

  it("doesn't wait for a removed device, but does for a temporary one", () => {
    const removed = createHeld([phone, laptop, setStatus(tablet, "removed")], removeWork);
    const temporary = createHeld([phone, laptop, setStatus(tablet, "temporary")], removeWork);
    const progress = confirm([[laptop.id, 2]]);

    expect(findDroppable({ ...removed, self: phone.id, progress }).activities).toEqual([work.id]);
    expect(isNothing(findDroppable({ ...temporary, self: phone.id, progress }))).toBe(true);
  });

  it("drops them right away for a device alone in its group", () => {
    const held = createHeld([phone], removeGymBlock);
    const markers = findDroppable({ ...held, self: phone.id, progress: new Map() });

    expect(markers).toEqual({ activities: [], blocks: [gymBlock.id] });
    expect(isNothing(markers)).toBe(false);
  });

  it("keeps an activity's marker while a block still points at it", () => {
    // The laptop added a block to the work activity that the phone deleted: the block merged in,
    // alive, and isn't shown, and the activity's row has to stay with it.
    const held = createHeld([phone], removeWork);
    const added = {
      ...convertPlan({ ...plan, blocks: [createBlock({ id: "3", activityId: "work" })] }),
    };
    const blockRow = requireValue(added.blocks.values().next().value, "the added block");
    const rows: Rows = {
      ...held.rows,
      blocks: new Map([...held.rows.blocks, [blockRow.id, blockRow]]),
    };
    const origins: Origins = {
      ...held.origins,
      blocks: new Map([
        ...held.origins.blocks,
        [blockRow.id, { counter: held.counter, sender: null }],
      ]),
    };

    expect(findDroppable({ ...held, rows, origins, self: phone.id, progress: new Map() })).toEqual({
      activities: [],
      blocks: [workBlock.id],
    });
  });

  it("drops nothing while the device can't tell who is in the group", () => {
    const withoutSelf = createHeld([laptop], removeWork);
    const removedSelf = createHeld([setStatus(phone, "removed"), laptop], removeWork);
    const joined = createHeld([phone], removeWork);
    const progress = confirm([[laptop.id, 2]]);

    expect(isNothing(findDroppable({ ...withoutSelf, self: phone.id, progress }))).toBe(true);
    expect(isNothing(findDroppable({ ...removedSelf, self: phone.id, progress }))).toBe(true);
    expect(
      isNothing(findDroppable({ ...joined, self: phone.id, progress, sponsor: laptop.id })),
    ).toBe(true);
  });

  it("drops a marker only as far as its own last change was confirmed", () => {
    const held = createHeld([phone, laptop], removeWork);
    const origins: Origins = {
      ...held.origins,
      blocks: new Map([
        ...held.origins.blocks,
        [workBlock.id, { counter: NO_CHANGE, sender: null }],
      ]),
    };

    expect(
      findDroppable({ ...held, origins, self: phone.id, progress: confirm([[laptop.id, 1]]) }),
    ).toEqual({ activities: [], blocks: [workBlock.id] });
  });

  it("leaves out the dropped rows and their origins, and the plan as it was", () => {
    const held = createHeld([phone], removeWork);
    const dropped = drop(held, { activities: [work.id], blocks: [workBlock.id] });

    expect(dropped.rows.activities.has(work.id)).toBe(false);
    expect(dropped.rows.blocks.has(workBlock.id)).toBe(false);
    expect(dropped.origins.activities.has(work.id)).toBe(false);
    expect(dropped.origins.blocks.has(workBlock.id)).toBe(false);
    expect(dropped.rows.activities.has(gym.id)).toBe(true);
    expect(readPlan(dropped.rows)).toEqual(readPlan(held.rows));
  });
});
