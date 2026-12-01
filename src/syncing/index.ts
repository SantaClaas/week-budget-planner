/**
 * Syncing in the app: the edge that puts the sync engine (src/sync/engine.ts) together with the
 * device's key and group (src/device/key.ts, src/sync/group.ts), the transport
 * (src/transport/index.ts) and the plan's database (src/storage/database.ts), see Finding each
 * other in docs/spec/self-service.md.
 *
 * One tab of the browser runs it, the one that holds its Web Lock: a device has one key, and the
 * relay knows it by one connection. When that tab closes, the lock passes to another, which starts
 * the engine there. The transport runs in a worker of its own, so a hidden tab's throttled timers
 * don't hold up the connection's keep-alives (see Where it runs in crates/transport/README.md).
 *
 * Nothing here loads on a normal start: the app first asks the vault whether this device syncs at
 * all (see `startIfOn` in src/App.tsx).
 */
import {
  nameBrowser,
  parseDeviceKey,
  parseRelay,
  type DeviceKey,
  type Relay,
} from "../device/index.ts";
import * as key from "../device/key.ts";
import type { Result } from "../result.ts";
import { createKeeper, loadSyncProgress, saveDeviceRow } from "../storage/database.ts";
import { start as startEngine, type EngineStatus, type Keeper } from "../sync/engine.ts";
import * as group from "../sync/group.ts";
import { create as createLink, PROTOCOL } from "../sync/link.ts";
import { start as startTransport, type Transport } from "../transport/index.ts";

/**
 * What the screens show about syncing: the engine's status, or "unreachable" while this browser's
 * node can't reach the relay (see What the person does in docs/spec/self-service.md).
 */
export type SyncingStatus = EngineStatus | "unreachable";

/** The Web Lock the tab that runs syncing holds. */
const LOCK_NAME = "week-budget-planner.sync";
/** The deadline of reaching the relay, of an attempt to connect, and of each message sent. */
const ATTEMPT_TIMEOUT_MILLISECONDS = 10_000;
/** How long a wait for the next message or connection is, before it's started again. */
const WAIT_TIMEOUT_MILLISECONDS = 60_000;
/** How often to try the devices that aren't connected, and the relay while it's unreachable. */
const RETRY_INTERVAL_MILLISECONDS = 3 * 60_000;

type Options = {
  /** Called whenever the status changes. */
  onStatus(status: SyncingStatus): void;
  /** Ends syncing in this tab: the engine stops, and the lock passes on. */
  readonly signal: AbortSignal;
};

/** Waits `milliseconds`, or less once `signal` aborts. */
function wait(milliseconds: number, signal: AbortSignal): Promise<"waited"> {
  const { promise, resolve } = Promise.withResolvers<"waited">();
  const timer = setTimeout(() => {
    resolve("waited");
  }, milliseconds);
  signal.addEventListener(
    "abort",
    () => {
      clearTimeout(timer);
      resolve("waited");
    },
    { once: true },
  );
  return promise;
}

/** Waits until `signal` aborts. */
function waitForAbort(signal: AbortSignal): Promise<"aborted"> {
  if (signal.aborted) return Promise.resolve("aborted");

  const { promise, resolve } = Promise.withResolvers<"aborted">();
  signal.addEventListener(
    "abort",
    () => {
      resolve("aborted");
    },
    { once: true },
  );
  return promise;
}

/**
 * Starts this browser's node on the relay of the app's own origin, trying again while it can't be
 * reached, and gives back its key, or undefined once `signal` aborts.
 */
async function spawn(
  transport: Transport,
  secret: key.NodeSecret,
  options: Options,
): Promise<DeviceKey | undefined> {
  for (;;) {
    if (options.signal.aborted) return undefined;

    // oxlint-disable-next-line no-await-in-loop -- one attempt at a time, then a wait before the next.
    const spawned = await transport.spawn(
      secret,
      location.origin,
      [PROTOCOL],
      ATTEMPT_TIMEOUT_MILLISECONDS,
    );
    if (typeof spawned !== "string") return parseDeviceKey(spawned.nodeId);

    options.onStatus("unreachable");
    // oxlint-disable-next-line no-await-in-loop -- the wait between two attempts.
    await wait(RETRY_INTERVAL_MILLISECONDS, options.signal);
  }
}

/**
 * Puts this device on the group's device list, if it isn't yet: a member reached through the
 * app's own relay, named as the browser says what it is. It's an action like any other, so the
 * other devices get it with the next sync.
 */
async function addToDeviceList(keeper: Keeper, self: DeviceKey, relay: Relay): Promise<"listed"> {
  const isListed = await keeper.hold((stored) => Promise.resolve(stored.rows.devices.has(self)));
  if (isListed) return "listed";

  const saved = await saveDeviceRow(
    {
      id: self,
      identity: { relay },
      name: nameBrowser(navigator.userAgent),
      membership: { status: "member", proof: null },
    },
    Temporal.Now.instant(),
  );
  if (saved === "newer-version") throw new Error("A newer version of the app runs in another tab.");

  return "listed";
}

/** Runs syncing in this tab until `options.signal` aborts. */
async function run(
  secret: key.NodeSecret,
  groupId: group.GroupId,
  options: Options,
): Promise<"stopped"> {
  const relay = parseRelay(new URL("/", location.origin).href);
  if (relay === undefined) throw new Error(`${location.origin} isn't a relay's address.`);

  await using cleanup = new AsyncDisposableStack();
  const transport = startTransport();
  cleanup.defer(async () => void (await transport.stop()));
  const self = await spawn(transport, secret, options);
  if (self === undefined) return "stopped";

  const keeper = createKeeper();
  await addToDeviceList(keeper, self, relay);
  const progress = await loadSyncProgress();
  if (progress === "newer-version") return "stopped";

  const engine = startEngine({
    self,
    groupId,
    link: createLink(transport),
    keeper,
    progress,
    attemptTimeout: ATTEMPT_TIMEOUT_MILLISECONDS,
    waitTimeout: WAIT_TIMEOUT_MILLISECONDS,
    retryInterval: RETRY_INTERVAL_MILLISECONDS,
    repeat(milliseconds, callback) {
      const interval = setInterval(callback, milliseconds);
      return () => {
        clearInterval(interval);
      };
    },
    readNow: () => Temporal.Now.instant(),
    onStatus: (status) => {
      options.onStatus(status);
    },
  });
  cleanup.defer(async () => void (await engine.stop()));

  // The network coming back, or the tab shown again, is when another device may be online now.
  const listening = new AbortController();
  cleanup.defer(() => {
    listening.abort();
  });
  window.addEventListener(
    "online",
    () => {
      engine.reach();
    },
    { signal: listening.signal },
  );
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState === "visible") engine.reach();
    },
    { signal: listening.signal },
  );

  await waitForAbort(options.signal);
  return "stopped";
}

/**
 * Starts syncing, when this device syncs in a group, in whichever tab holds the lock: this one now,
 * or later, when the tab holding it closes.
 *
 * @returns "started", "off" when this device syncs in no group, or why its key can't be read.
 */
export async function start(options: Options): Promise<Result<"started", "off" | key.KeyProblem>> {
  const groupId = await group.load();
  if (groupId === undefined || groupId === "unavailable") return "off";

  const secret = await key.load();
  if (secret === undefined) return "off";

  if (typeof secret === "string") return secret;

  navigator.locks
    .request(LOCK_NAME, { signal: options.signal }, () => run(secret, groupId, options))
    .catch((error: unknown) => {
      // Stopping while still waiting for the lock leaves the queue, which rejects the request.
      if (error instanceof DOMException && error.name === "AbortError") return;

      console.error("[syncing] syncing stopped", error);
    });
  return "started";
}

/**
 * Turns syncing on: makes the device's key, and a group of one, this device, unless it's in one
 * already, and starts syncing. Adding another device then brings it into the group.
 */
export async function turnOn(options: Options): ReturnType<typeof start> {
  const secret = await key.create();
  if (typeof secret === "string") return secret;

  const existing = await group.load();
  if (existing === "unavailable") return "unavailable";

  if (existing === undefined && (await group.keep(group.create())) === "unavailable") {
    return "unavailable";
  }

  return start(options);
}
