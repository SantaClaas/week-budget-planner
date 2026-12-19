/**
 * The sync check (sync-check.html): two devices in one page, each with a transport of its own and
 * its rows in memory, sync the example week from one to the other through the server's relay, with
 * the real engine, link, codec and framing. Nothing in the app adds a device yet, so this page is
 * how the browser test runs the engine on the real transport.
 *
 * `?timeout=<milliseconds>` sets the deadline of each attempt; it's 10 s without one.
 */
import { parseDeviceName, parseRelay, type DeviceKey, type DeviceName } from "../device/index.ts";
import { convertPlan, readPlan, type Rows } from "../merge/index.ts";
import type { DeviceRow } from "../merge/row.ts";
import { LOWEST } from "../merge/stamp/index.ts";
import { parseDeviceKey } from "../device/index.ts";
import { createExampleWeek } from "../plan/example.ts";
import { createEmptyPlan, randomIds, type Plan } from "../plan/index.ts";
import type { Result } from "../result.ts";
import { start as startTransport, type Problem } from "../transport/index.ts";
import { start as startEngine, type EngineStatus, type Keeper, type Stored } from "./engine.ts";
import { parseGroupId } from "./group.ts";
import { create as createLink, PROTOCOL } from "./link.ts";
import { createEmptyOrigins, noteAction, parseChangeNumber } from "./origin.ts";
import type { PeerProgress } from "./protocol.ts";
import * as marker from "./marker.ts";
import type { Droppable } from "./marker.ts";

/** The page's default Trusted Types policy, as in src/transport/check.ts. */
globalThis.trustedTypes?.createPolicy("default", {
  createHTML: () => null,
  createScriptURL: (input) =>
    new URL(input, location.href).origin === location.origin ? input : null,
});

const DEFAULT_TIMEOUT_MILLISECONDS = 10_000;

/** Where the check ended: "synced", or what went wrong. */
type Outcome = "synced" | "not-synced" | "invalid-key" | EngineStatus | Problem;

/** A device's rows in memory: what the engine keeps, without a database. */
class MemoryKeeper implements Keeper {
  stored: Stored;
  readonly #listeners = new Set<() => void>();
  #lock: Promise<unknown> = Promise.resolve();

  constructor(stored: Stored) {
    this.stored = stored;
  }

  hold<Value>(work: (stored: Stored) => Promise<Value>): Promise<Value> {
    const held = this.#lock.then(() => work(this.stored));
    this.#lock = held.catch((error: unknown) => {
      console.error("[sync]", error);
    });
    return held;
  }

  saveMerge(merged: Parameters<Keeper["saveMerge"]>[0]): Promise<"saved"> {
    this.stored = { rows: merged.rows, origins: merged.origins, counter: merged.counter };
    return Promise.resolve("saved");
  }

  saveProgress(_peer: DeviceKey, _progress: PeerProgress): Promise<"saved"> {
    return Promise.resolve("saved");
  }

  dropMarkers(markers: Droppable): Promise<"dropped"> {
    this.stored = { ...this.stored, ...marker.drop(this.stored, markers) };
    return Promise.resolve("dropped");
  }

  announce(): void {
    for (const listener of this.#listeners) listener();
  }

  /** Calls back when a merge was saved; the check has no tabs to tell. */
  onLocalChange(): () => void {
    return () => {
      // Nothing saves an action in this page.
    };
  }

  /**
   * Calls back after each merge.
   * @mustUse Gives back the function that stops it.
   */
  onMerge(callback: () => void): () => void {
    this.#listeners.add(callback);
    return () => {
      this.#listeners.delete(callback);
    };
  }
}

function readTimeout(search: string): number {
  const text = new URLSearchParams(search).get("timeout");
  const value = Number(text);
  return text !== null && /^\d+$/u.test(text) && value > 0 ? value : DEFAULT_TIMEOUT_MILLISECONDS;
}

/** A device's row: a member reached through this page's relay. */
function createDeviceRow(key: DeviceKey, name: DeviceName): Result<DeviceRow, "invalid-key"> {
  const relay = parseRelay(new URL("/", location.origin).href);
  if (relay === undefined) return "invalid-key";

  return {
    id: key,
    identity: { value: { relay }, stamp: LOWEST },
    name: { value: name, stamp: LOWEST },
    membership: { value: { status: "member", proof: null }, stamp: LOWEST },
  };
}

/** The rows a device starts with: its plan, and the device list, as its change 1. */
function createStored(plan: Plan, devices: readonly DeviceRow[]): Stored {
  const rows: Rows = {
    ...convertPlan(plan),
    devices: new Map(devices.values().map((device) => [device.id, device])),
  };
  const counter = parseChangeNumber(1);
  if (counter === "out-of-range") throw new RangeError("1 is a change number.");

  return {
    rows,
    origins: noteAction(convertPlan(createEmptyPlan()), rows, createEmptyOrigins(), counter),
    counter,
  };
}

/** Starts a transport whose node accepts the sync protocol, and gives back its device's key. */
async function spawn(timeout: number) {
  const transport = startTransport();
  const spawned = await transport.spawn(
    crypto.getRandomValues(new Uint8Array(32)),
    location.origin,
    [PROTOCOL],
    timeout,
  );
  if (typeof spawned === "string") return spawned;

  const key = parseDeviceKey(spawned.nodeId);
  return key === undefined ? "invalid-key" : { transport, key };
}

const output = document.querySelector("output");

function report(outcome: Outcome, startedAt: number): void {
  console.info(`[sync] ${outcome} after ${Math.round(performance.now() - startedAt)} ms`);
  document.documentElement.dataset["outcome"] = outcome;
  if (output !== null) output.value = outcome;
}

async function runCheck(): Promise<Outcome> {
  const timeout = readTimeout(location.search);
  const [first, second] = await Promise.all([spawn(timeout), spawn(timeout)]);
  if (typeof first === "string") return first;

  if (typeof second === "string") return second;

  const name = parseDeviceName("Sync check");
  if (name === undefined) return "invalid-key";

  const firstRow = createDeviceRow(first.key, name);
  const secondRow = createDeviceRow(second.key, name);
  if (typeof firstRow !== "object" || typeof secondRow !== "object") return "invalid-key";

  const devices = [firstRow, secondRow];
  const groupId = parseGroupId("0123456789abcdef0123456789abcdef");
  if (groupId === undefined) return "invalid-key";

  const example = createExampleWeek(Temporal.Now.instant(), randomIds);
  const sender = new MemoryKeeper(createStored(example, devices));
  const receiver = new MemoryKeeper(createStored(createEmptyPlan(), devices));
  const { promise: synced, resolve } = Promise.withResolvers<Outcome>();
  const stopWatching = receiver.onMerge(() => {
    const isSynced = readPlan(receiver.stored.rows).activities.length === example.activities.length;
    if (isSynced) resolve("synced");
  });
  const startDevice = (device: typeof first, keeper: MemoryKeeper) =>
    startEngine({
      self: device.key,
      groupId,
      link: createLink(device.transport),
      keeper,
      progress: new Map(),
      attemptTimeout: timeout,
      waitTimeout: timeout,
      retryInterval: timeout,
      repeat: (milliseconds, callback) => {
        const interval = setInterval(callback, milliseconds);
        return () => {
          clearInterval(interval);
        };
      },
      readNow: () => Temporal.Now.instant(),
      onStatus: (status) => {
        console.info("[sync]", device.key.slice(0, 8), status);
        if (status === "removed" || status === "newer-version") resolve(status);
      },
    });
  const engines = [startDevice(first, sender), startDevice(second, receiver)];
  setTimeout(() => {
    resolve("not-synced");
  }, timeout * 3);

  const outcome = await synced;
  stopWatching();
  await Promise.all(engines.map((engine) => engine.stop()));
  await Promise.all([first.transport.stop(), second.transport.stop()]);
  return outcome;
}

const startedAt = performance.now();
// A mistake, such as a worker that failed, shows in the console and leaves the result "running".
try {
  report(await runCheck(), startedAt);
} catch (error) {
  console.error("[sync]", error);
}
