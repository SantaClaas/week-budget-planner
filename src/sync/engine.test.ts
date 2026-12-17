import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import type { DeviceKey } from "../device/index.ts";
import { make, setDevice, type DeviceValues } from "../merge/change.ts";
import { convertPlan, readPlan, type Rows } from "../merge/index.ts";
import type { DeviceRow } from "../merge/row.ts";
import { createDevice, createStamp, requireValue } from "../merge/test-data.ts";
import { parseDeviceName, parseRelay } from "../device/index.ts";
import { createEmptyPlan, type Plan } from "../plan/index.ts";
import { createActivity } from "../plan/test-data.ts";
import type { Result } from "../result.ts";
import {
  start,
  type Channel,
  type ChannelProblem,
  type Engine,
  type EngineOptions,
  type EngineStatus,
  type Keeper,
  type Link,
  type Stored,
} from "./engine.ts";
import { parseGroupId } from "./group.ts";
import { PROTOCOL_VERSION, type Message } from "./message.ts";
import {
  NO_CHANGE,
  createEmptyOrigins,
  incrementChangeNumber,
  noteAction,
  parseChangeNumber,
} from "./origin.ts";
import { admit, type OpenCode } from "./join/admit.ts";
import { request } from "./join/request.ts";
import type { PeerProgress } from "./protocol.ts";
import * as marker from "./marker.ts";
import type { Droppable } from "./marker.ts";

const GROUP_ID = requireValue(parseGroupId("0123456789abcdef0123456789abcdef"), "group id");
const NOW = Temporal.Instant.from("2026-11-30T08:00:00Z");

/** One end of an in-memory connection: what it was sent waits in its inbox. */
type End = Channel & {
  inbox: unknown[];
  isClosed: boolean;
  wake: () => void;
  /** Ends a slow network's wait before a message is read, once the connection closes. */
  cancelDelay: () => void;
};

/** Does nothing: a callback nobody has set yet. */
function ignore(): void {
  // Nothing to do.
}

/** A promise that never settles: a wait for something that never comes. */
const waitForever = <Value>(): Promise<Value> => new Promise<Value>(ignore);

/** An end before it's connected: it has nothing, and closes everything. */
const createEnd = (): End => ({
  inbox: [],
  isClosed: false,
  wake: ignore,
  cancelDelay: ignore,
  send: () => Promise.resolve<Result<"sent", ChannelProblem>>("closed"),
  receive: () => Promise.resolve<Result<{ message: unknown }, ChannelProblem>>("closed"),
  close: () => Promise.resolve(),
});

/** Waits the given milliseconds, as a slow network does before a message arrives, until closed. */
const waitFor = (end: End, milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, milliseconds);
    end.cancelDelay = () => {
      clearTimeout(timer);
      resolve();
    };
  });

/**
 * A pair of connected ends, which pass messages as JSON, as the codec does. Closing one drops what
 * the other hadn't read yet, as a QUIC connection may, so only the end that receives last can know
 * everything arrived. With a `delay`, each message is read that many milliseconds after it was
 * waited for, as over a slow relay.
 */
function createPair(delay: number): [End, End] {
  const first = createEnd();
  const second = createEnd();
  const connect = (self: End, other: End): void => {
    self.send = (message: Message) => {
      if (self.isClosed || other.isClosed) return Promise.resolve("closed");

      other.inbox.push(JSON.parse(JSON.stringify(message)));
      other.wake();
      return Promise.resolve("sent");
    };
    self.receive = async () => {
      while (self.inbox.length === 0 && !self.isClosed && !other.isClosed) {
        // oxlint-disable-next-line no-await-in-loop -- waits for the next message, one at a time.
        await new Promise<void>((resolve) => {
          self.wake = resolve;
        });
      }

      if (delay > 0) await waitFor(self, delay);

      const [message] = self.inbox.splice(0, 1);
      return self.isClosed || message === undefined ? "closed" : { message };
    };
    self.close = () => {
      self.isClosed = true;
      // As QUIC may: the other end drops what it received but hadn't read yet.
      other.inbox.length = 0;
      self.wake();
      other.wake();
      self.cancelDelay();
      other.cancelDelay();
      return Promise.resolve();
    };
  };
  connect(first, second);
  connect(second, first);
  return [first, second];
}

/** The channel a connection gave, or a throw for the reason it gave none. */
function requireChannel(connected: Channel | ChannelProblem): Channel {
  if (typeof connected === "string") throw new Error(`No connection: ${connected}`);

  return connected;
}

/** Devices that reach each other while they're online, as through the relay. */
class Network {
  readonly #waiting = new Map<
    DeviceKey,
    ((accepted: { peer: DeviceKey; channel: End }) => void)[]
  >();
  readonly #pending = new Map<DeviceKey, { peer: DeviceKey; channel: End }[]>();
  readonly #online = new Set<DeviceKey>();
  readonly ends: End[] = [];
  /** How long each message takes to be read, in milliseconds. */
  readonly #delay: number;

  constructor(delay = 0) {
    this.#delay = delay;
  }

  setOnline(device: DeviceKey, isOnline: boolean): void {
    if (isOnline) {
      this.#online.add(device);
      return;
    }

    this.#online.delete(device);
  }

  /** How many connections are open. */
  countOpen(): number {
    return this.ends.filter((end) => !end.isClosed).length / 2;
  }

  createLink(self: DeviceKey): Link {
    return {
      connect: (peer) => {
        if (!this.#online.has(self) || !this.#online.has(peer)) return Promise.resolve("timeout");

        const [local, remote] = createPair(this.#delay);
        this.ends.push(local, remote);
        const accepted = { peer: self, channel: remote };
        const waiting = this.#waiting.get(peer)?.shift();
        if (waiting !== undefined) {
          waiting(accepted);
          return Promise.resolve(local);
        }

        this.#pending.set(peer, [...(this.#pending.get(peer) ?? []), accepted]);
        return Promise.resolve(local);
      },
      accept: () => {
        const pending = this.#pending.get(self)?.shift();
        if (pending !== undefined) return Promise.resolve(pending);

        return new Promise((resolve) => {
          this.#waiting.set(self, [...(this.#waiting.get(self) ?? []), resolve]);
        });
      },
    };
  }
}

/** A device's storage in memory, with the save lock as a queue. */
class MemoryKeeper implements Keeper {
  stored: Stored;
  readonly progress = new Map<DeviceKey, PeerProgress>();
  failingMerges = 0;
  announcements = 0;
  readonly #listeners = new Set<() => void>();
  #lock: Promise<unknown> = Promise.resolve();

  constructor(stored: Stored) {
    this.stored = stored;
  }

  hold<Value>(work: (stored: Stored) => Promise<Value>): Promise<Value> {
    const held = this.#lock.then(() => work(this.stored));
    this.#lock = held.catch(ignore);
    return held;
  }

  saveMerge(merged: Parameters<Keeper["saveMerge"]>[0]): Promise<"saved"> {
    if (this.failingMerges > 0) {
      this.failingMerges -= 1;
      return Promise.reject(new Error("The disk is full."));
    }

    this.stored = { rows: merged.rows, origins: merged.origins, counter: merged.counter };
    return Promise.resolve("saved");
  }

  saveProgress(peer: DeviceKey, progress: PeerProgress): Promise<"saved"> {
    this.progress.set(peer, progress);
    return Promise.resolve("saved");
  }

  dropMarkers(markers: Droppable): Promise<"dropped"> {
    this.stored = { ...this.stored, ...marker.drop(this.stored, markers) };
    return Promise.resolve("dropped");
  }

  announce(): void {
    this.announcements += 1;
  }

  onLocalChange(callback: () => void): () => void {
    this.#listeners.add(callback);
    return () => {
      this.#listeners.delete(callback);
    };
  }

  /** Saves an action on the device list as a tab does, and tells the engine. */
  async addDevice(values: DeviceValues, time: number): Promise<"added"> {
    await this.hold((stored) => {
      const made = setDevice(stored.rows, values, createStamp(time, 0, "adder"));
      const counter = incrementChangeNumber(stored.counter);
      if (counter === "out-of-range") throw new Error("The test's counter is at its highest.");

      this.stored = {
        rows: made.rows,
        origins: noteAction(stored.rows, made.rows, stored.origins, counter),
        counter,
      };
      return Promise.resolve();
    });
    for (const listener of this.#listeners) listener();

    return "added";
  }

  /** Saves an action as a tab does, and tells the engine. */
  async act(self: DeviceKey, time: number, perform: (plan: Plan) => Plan): Promise<void> {
    await this.hold((stored) => {
      const made = make(stored.rows, perform, createStamp(time, 0, self.slice(0, 8)));
      const counter = incrementChangeNumber(stored.counter);
      if (counter === "out-of-range") throw new Error("The test's counter is at its highest.");

      this.stored = {
        rows: made.rows,
        origins: noteAction(stored.rows, made.rows, stored.origins, counter),
        counter,
      };
      return Promise.resolve();
    });
    for (const listener of this.#listeners) listener();
  }
}

const phoneRow = createDevice("a", createStamp(1_764_000_000_000, 0, "phone"));
const laptopRow = createDevice("b", createStamp(1_764_000_000_000, 0, "phone"));
/** The phone, as the laptop sees it once the laptop removed it. */
const removedPhone: DeviceRow = {
  ...phoneRow,
  membership: {
    value: { status: "removed", proof: null },
    stamp: createStamp(1_764_000_000_400, 0, "laptop"),
  },
};
/** The phone's Hello, as its engine would send it. */
const phoneHello = {
  type: "hello",
  version: PROTOCOL_VERSION,
  groupId: GROUP_ID,
  counter: NO_CHANGE,
  received: NO_CHANGE,
} as const satisfies Message;

/** The rows a device starts with: the plan, and the device list. */
function createStored(plan: Plan, members: readonly DeviceRow[]): Stored {
  const rows: Rows = {
    ...convertPlan(plan),
    devices: new Map(members.values().map((device) => [device.id, device])),
  };
  const one = parseChangeNumber(1);
  if (one === "out-of-range") throw new Error("The test has no counter.");

  return {
    rows,
    origins: noteAction(convertPlan(createEmptyPlan()), rows, createEmptyOrigins(), one),
    counter: one,
  };
}

const workPlan: Plan = {
  ...createEmptyPlan(),
  activities: [createActivity({ id: "work", name: "Work" })],
};

const renameWork =
  (name: string) =>
  (plan: Plan): Plan => ({
    ...plan,
    activities: plan.activities.map((activity) =>
      activity.id === "work" ? { ...activity, name: createActivity({ name }).name } : activity,
    ),
  });

/** A device in a test: its engine, its storage and what it said about syncing. */
type Device = {
  readonly key: DeviceKey;
  readonly keeper: MemoryKeeper;
  readonly statuses: EngineStatus[];
  readonly tick: () => void;
  engine: Engine;
};

const running: Engine[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((engine) => engine.stop()));
});

function startDevice(
  network: Network,
  row: DeviceRow,
  stored: Stored,
  more: Partial<EngineOptions> = {},
): Device {
  const keeper = new MemoryKeeper(stored);
  const statuses: EngineStatus[] = [];
  let repeated: () => void = ignore;
  network.setOnline(row.id, true);
  const engine = start({
    self: row.id,
    groupId: GROUP_ID,
    link: network.createLink(row.id),
    keeper,
    progress: new Map(),
    attemptTimeout: 1000,
    waitTimeout: 60_000,
    retryInterval: 60_000,
    repeat: (_milliseconds, callback) => {
      repeated = callback;
      return () => {
        repeated = ignore;
      };
    },
    readNow: () => NOW,
    onStatus: (status) => {
      statuses.push(status);
    },
    ...more,
  });
  running.push(engine);
  return {
    key: row.id,
    keeper,
    statuses,
    tick: () => {
      repeated();
    },
    engine,
  };
}

const readNames = (device: Device): string[] =>
  readPlan(device.keeper.stored.rows).activities.map((activity) => activity.name);

describe("the sync engine", () => {
  it("brings two devices in step when they connect", async () => {
    const network = new Network();
    const members = [phoneRow, laptopRow];
    const phone = startDevice(network, phoneRow, createStored(workPlan, members));
    await phone.keeper.act(phone.key, 1_764_000_000_100, renameWork("Office"));
    const laptop = startDevice(network, laptopRow, createStored(workPlan, members));

    await vi.waitFor(() => {
      expect(readNames(laptop)).toEqual(["Office"]);
      expect(phone.statuses.at(-1)).toBe("in-step");
      expect(laptop.statuses.at(-1)).toBe("in-step");
    });
    expect(laptop.keeper.announcements).toBeGreaterThan(0);
  });

  it("keeps one connection when both devices connect to each other at once", async () => {
    const network = new Network();
    const members = [phoneRow, laptopRow];
    network.setOnline(phoneRow.id, true);
    network.setOnline(laptopRow.id, true);
    const phone = startDevice(network, phoneRow, createStored(workPlan, members));
    const laptop = startDevice(network, laptopRow, createStored(workPlan, members));

    await vi.waitFor(() => {
      expect(network.ends).toHaveLength(4);
      expect(network.countOpen()).toBe(1);
      expect(phone.statuses.at(-1)).toBe("in-step");
      expect(laptop.statuses.at(-1)).toBe("in-step");
    });
  });

  it("sends a change saved while connected", async () => {
    const network = new Network();
    const members = [phoneRow, laptopRow];
    const phone = startDevice(network, phoneRow, createStored(workPlan, members));
    const laptop = startDevice(network, laptopRow, createStored(workPlan, members));
    await vi.waitFor(() => {
      expect(laptop.statuses.at(-1)).toBe("in-step");
    });

    await laptop.keeper.act(laptop.key, 1_764_000_000_200, renameWork("Job"));

    await vi.waitFor(() => {
      expect(readNames(phone)).toEqual(["Job"]);
      expect(laptop.statuses.at(-1)).toBe("in-step");
    });
    expect(laptop.statuses).toContain("syncing");
  });

  it("deletes a deletion marker from storage once the other device has it", async () => {
    const network = new Network();
    const members = [phoneRow, laptopRow];
    const phone = startDevice(network, phoneRow, createStored(workPlan, members));
    const laptop = startDevice(network, laptopRow, createStored(workPlan, members));
    await vi.waitFor(() => {
      expect(laptop.statuses.at(-1)).toBe("in-step");
    });
    const workId = createActivity({ id: "work" }).id;

    await phone.keeper.act(phone.key, 1_764_000_000_300, (plan) => ({ ...plan, activities: [] }));

    await vi.waitFor(() => {
      expect(phone.keeper.stored.rows.activities.has(workId)).toBe(false);
      expect(laptop.keeper.stored.rows.activities.has(workId)).toBe(false);
    });
    expect(readNames(phone)).toEqual([]);
    expect(readNames(laptop)).toEqual([]);
  });

  it("is alone while the other device is offline, and syncs once it's reached", async () => {
    const network = new Network();
    const members = [phoneRow, laptopRow];
    network.setOnline(laptopRow.id, false);
    const phone = startDevice(network, phoneRow, createStored(workPlan, members));
    await phone.keeper.act(phone.key, 1_764_000_000_300, renameWork("Office"));
    await vi.waitFor(() => {
      expect(phone.statuses).toEqual(["alone"]);
    });

    const laptop = startDevice(network, laptopRow, createStored(workPlan, members));
    await laptop.engine.stop();
    network.setOnline(laptopRow.id, true);
    laptop.engine = start({
      self: laptopRow.id,
      groupId: GROUP_ID,
      link: network.createLink(laptopRow.id),
      keeper: laptop.keeper,
      progress: new Map(),
      attemptTimeout: 1000,
      waitTimeout: 60_000,
      retryInterval: 60_000,
      // Nothing repeats here: the phone's timer is what reaches the laptop.
      repeat: () => ignore,
      readNow: () => NOW,
      onStatus: (status) => {
        laptop.statuses.push(status);
      },
    });
    running.push(laptop.engine);
    phone.tick();

    await vi.waitFor(() => {
      expect(readNames(laptop)).toEqual(["Office"]);
    });
  });

  it("turns syncing off on a device the others removed", async () => {
    const network = new Network();
    const phone = startDevice(network, phoneRow, createStored(workPlan, [phoneRow, laptopRow]));
    startDevice(network, laptopRow, createStored(workPlan, [removedPhone, laptopRow]));

    await vi.waitFor(() => {
      expect(phone.statuses.at(-1)).toBe("removed");
    });
    expect(network.countOpen()).toBe(0);
  });

  it("tells a removed device it was removed over a slow network, with its own messages on the way", async () => {
    // The removed phone's Hello is still on its way when the laptop refuses it, so the laptop
    // reads it after it let the connection go; it has to wait for the phone to close all the same.
    const network = new Network(20);
    const phone = startDevice(network, phoneRow, createStored(workPlan, [phoneRow, laptopRow]));
    startDevice(network, laptopRow, createStored(workPlan, [removedPhone, laptopRow]));

    await vi.waitFor(() => {
      expect(phone.statuses.at(-1)).toBe("removed");
    });
    await vi.waitFor(() => {
      expect(network.countOpen()).toBe(0);
    });
  });

  it("closes a refused connection at once when it stops", async () => {
    // The phone never reads the laptop's answer, so only stopping the laptop can close it.
    const network = new Network();
    const laptop = startDevice(
      network,
      laptopRow,
      createStored(workPlan, [removedPhone, laptopRow]),
    );
    const link = network.createLink(phoneRow.id);
    network.setOnline(phoneRow.id, true);
    const channel = requireChannel(await link.connect(laptopRow.id, 1000));

    expect(await channel.send(phoneHello, 1000)).toBe("sent");
    // The laptop's end of the connection, which only it closes.
    const [phoneEnd, laptopEnd] = network.ends;
    await vi.waitFor(() => {
      expect(phoneEnd?.inbox).toContainEqual(expect.objectContaining({ type: "refused" }));
    });
    expect(laptopEnd?.isClosed).toBe(false);
    await laptop.engine.stop();
    expect(laptopEnd?.isClosed).toBe(true);
  });

  it("closes a refused connection after one wait, however much the device sends meanwhile", async () => {
    const network = new Network();
    startDevice(network, laptopRow, createStored(workPlan, [removedPhone, laptopRow]), {
      waitTimeout: 200,
    });
    const link = network.createLink(phoneRow.id);
    network.setOnline(phoneRow.id, true);
    const channel = requireChannel(await link.connect(laptopRow.id, 1000));
    expect(await channel.send(phoneHello, 1000)).toBe("sent");
    const [phoneEnd, laptopEnd] = network.ends;
    await vi.waitFor(() => {
      expect(phoneEnd?.inbox).toContainEqual(expect.objectContaining({ type: "refused" }));
    });

    // A message well within each wait, which would keep the connection open if each reset it.
    const sending = setInterval(() => {
      void channel.send(phoneHello, 1000);
    }, 50);
    onTestFinished(() => {
      clearInterval(sending);
    });
    await vi.waitFor(
      () => {
        expect(laptopEnd?.isClosed).toBe(true);
      },
      { timeout: 1000 },
    );
  });

  it("closes the connection when a merge can't be saved, and gets the rows again later", async () => {
    const network = new Network();
    const members = [phoneRow, laptopRow];
    const phone = startDevice(network, phoneRow, createStored(workPlan, members));
    await phone.keeper.act(phone.key, 1_764_000_000_500, renameWork("Office"));
    network.setOnline(laptopRow.id, false);
    const laptop = startDevice(network, laptopRow, createStored(workPlan, members));
    laptop.keeper.failingMerges = 1;
    const errors = vi.spyOn(console, "error").mockImplementation(ignore);

    network.setOnline(laptopRow.id, true);
    laptop.engine.reach();
    await vi.waitFor(() => {
      expect(errors).toHaveBeenCalled();
      expect(network.countOpen()).toBe(0);
    });
    expect(readNames(laptop)).toEqual(["Work"]);

    laptop.tick();
    await vi.waitFor(() => {
      expect(readNames(laptop)).toEqual(["Office"]);
    });
    errors.mockRestore();
  });

  it("says a newer version is needed when the other device's messages are newer", async () => {
    const network = new Network();
    const members = [phoneRow, laptopRow];
    const phone = startDevice(network, phoneRow, createStored(workPlan, members));
    // The laptop's end of a connection whose messages its codec reads as a newer app's.
    const [, remote] = createPair(0);
    remote.receive = () => Promise.resolve("newer-version");
    const link: Link = {
      connect: () => Promise.resolve(remote),
      accept: waitForever,
    };
    const statuses: EngineStatus[] = [];
    const laptop = start({
      self: laptopRow.id,
      groupId: GROUP_ID,
      link,
      keeper: new MemoryKeeper(createStored(workPlan, members)),
      progress: new Map(),
      attemptTimeout: 1000,
      waitTimeout: 60_000,
      retryInterval: 60_000,
      repeat: () => ignore,
      readNow: () => NOW,
      onStatus: (status) => {
        statuses.push(status);
      },
    });
    running.push(laptop);

    await vi.waitFor(() => {
      expect(statuses.at(-1)).toBe("newer-version");
    });
    expect(phone.statuses).not.toContain("newer-version");
  });
});

describe("joining with a code", () => {
  const secret = Uint8Array.from({ length: 16 }, (_, index) => index);
  const name = requireValue(parseDeviceName("Firefox on Linux"), "name");
  const relay = requireValue(parseRelay("https://relay.example/"), "relay");

  /** The phone, in a group of one, letting in whoever the test's `confirm` lets in. */
  function startPhone(network: Network, confirm: () => boolean) {
    const code: OpenCode = { secret, confirm: () => Promise.resolve(confirm()) };
    let open: OpenCode | undefined = code;
    const keeper: { current?: MemoryKeeper } = {};
    const phone = startDevice(network, phoneRow, createStored(workPlan, [phoneRow]), {
      admit: (peer, channel) =>
        admit(
          {
            self: phoneRow.id,
            groupId: GROUP_ID,
            timeout: 1000,
            readCode: () => open,
            useCode: (used) => {
              const isOpen = open === used;
              open = undefined;
              return isOpen;
            },
            addDevice: (device) =>
              requireValue(keeper.current, "keeper").addDevice(device, 1_764_000_000_600),
          },
          peer,
          channel,
        ),
    });
    keeper.current = phone.keeper;
    return phone;
  }

  /** The laptop asking to join through the phone, with the code's secret `withSecret`. */
  async function askToJoin(
    network: Network,
    withSecret: Uint8Array<ArrayBuffer>,
    row: DeviceRow = laptopRow,
  ) {
    network.setOnline(row.id, true);
    const channel = await network.createLink(row.id).connect(phoneRow.id, 1000);
    if (typeof channel === "string") throw new TypeError(`Not connected: ${channel}.`);

    const comparisons: string[] = [];
    const joined = await request(
      {
        self: row.id,
        inviting: phoneRow.id,
        secret: withSecret,
        name,
        relay,
        timeout: 1000,
        showComparison: (comparison) => {
          comparisons.push(comparison);
        },
      },
      channel,
    );
    return { joined, channel, comparisons };
  }

  it("lets a device in that the person confirms, and syncs it on the same connection", async () => {
    const network = new Network();
    const phone = startPhone(network, () => true);
    await vi.waitFor(() => {
      expect(phone.statuses).toEqual(["alone"]);
    });

    const { joined, channel, comparisons } = await askToJoin(network, secret);
    expect(joined).toEqual({ groupId: GROUP_ID });
    expect(comparisons).toEqual([expect.stringMatching(/^\d{3} \d{3}$/u)]);
    const laptop = startDevice(network, laptopRow, createStored(createEmptyPlan(), []), {
      joinedThrough: { peer: phoneRow.id, channel },
    });

    await vi.waitFor(() => {
      expect(readNames(laptop)).toEqual(["Work"]);
      expect(laptop.keeper.stored.rows.devices.keys().toArray().toSorted()).toEqual(
        [phoneRow.id, laptopRow.id].toSorted(),
      );
      expect(laptop.statuses.at(-1)).toBe("in-step");
    });
    expect(phone.keeper.stored.rows.devices.get(laptopRow.id)?.name.value).toBe(name);
  });

  it("declines a device the person doesn't confirm, and the code works only once", async () => {
    const network = new Network();
    startPhone(network, () => false);
    expect((await askToJoin(network, secret)).joined).toBe("not-confirmed");
    expect((await askToJoin(network, secret)).joined).toBe("invalid-code");
  });

  it("lets in one device of two that try the same code at once", async () => {
    const network = new Network();
    startPhone(network, () => true);
    const tablet = createDevice("c", createStamp(1_764_000_000_000, 0, "phone"));
    const results = (
      await Promise.all([askToJoin(network, secret), askToJoin(network, secret, tablet)])
    ).map((asked) => asked.joined);
    expect(results).toContainEqual({ groupId: GROUP_ID });
    expect(results).toContain("invalid-code");
  });

  it("tells a removed device it was removed, also while codes are let in", async () => {
    const network = new Network();
    const removedLaptop: DeviceRow = {
      ...laptopRow,
      membership: {
        value: { status: "removed", proof: null },
        stamp: createStamp(1_764_000_000_400, 0, "phone"),
      },
    };
    const phone = startPhone(network, () => true);
    await phone.keeper.addDevice(
      {
        id: removedLaptop.id,
        identity: removedLaptop.identity.value,
        name: removedLaptop.name.value,
        membership: removedLaptop.membership.value,
      },
      1_764_000_000_400,
    );
    const laptop = startDevice(network, laptopRow, createStored(workPlan, [phoneRow, laptopRow]));

    await vi.waitFor(() => {
      expect(laptop.statuses.at(-1)).toBe("removed");
    });
  });

  it("reaches the device it joined through after a reload, before the list arrived", async () => {
    const network = new Network();
    const phone = startDevice(network, phoneRow, createStored(workPlan, [phoneRow, laptopRow]));
    await vi.waitFor(() => {
      expect(phone.statuses).toEqual(["alone"]);
    });
    // The laptop was let in and reloaded before the phone's list reached it.
    const laptop = startDevice(network, laptopRow, createStored(createEmptyPlan(), []), {
      sponsor: phoneRow.id,
    });

    await vi.waitFor(() => {
      expect(readNames(laptop)).toEqual(["Work"]);
      expect(laptop.keeper.stored.rows.devices.has(phoneRow.id)).toBe(true);
    });
  });

  it("stops reaching the device it joined through once the list says it was removed", async () => {
    const network = new Network();
    // The phone is online, but nothing answers for it: any attempt shows as an open connection.
    network.setOnline(phoneRow.id, true);
    const laptop = startDevice(
      network,
      laptopRow,
      createStored(workPlan, [removedPhone, laptopRow]),
      { sponsor: phoneRow.id },
    );
    await vi.waitFor(() => {
      expect(laptop.statuses).toEqual(["alone"]);
    });

    laptop.tick();
    laptop.engine.reach();
    await vi.waitFor(() => {
      expect(laptop.statuses).toEqual(["alone"]);
    });
    expect(network.ends).toEqual([]);
  });

  it("declines a proof made with another secret", async () => {
    const network = new Network();
    const phone = startPhone(network, () => true);
    const other = Uint8Array.from({ length: 16 }, () => 7);
    expect((await askToJoin(network, other)).joined).toBe("invalid-code");
    expect(phone.keeper.stored.rows.devices.has(laptopRow.id)).toBe(false);
  });
});
