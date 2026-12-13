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
 * all (see `startSyncingIfOn` in src/App.tsx).
 */
import {
  nameBrowser,
  parseDeviceKey,
  parseRelay,
  type DeviceKey,
  type Relay,
} from "../device/index.ts";
import * as key from "../device/key.ts";
import * as vault from "../device/vault.ts";
import type { Result } from "../result.ts";
import {
  addDeviceRow,
  create as createStore,
  createKeeper,
  dropPlan,
  loadSyncProgress,
  removeDeviceRow,
} from "../storage/database.ts";
import { start as startEngine, type Channel, type EngineStatus } from "../sync/engine.ts";
import * as group from "../sync/group.ts";
import { admit, type JoinRequest, type OpenCode } from "../sync/join/admit.ts";
import * as joinCode from "../sync/join/code.ts";
import { request, type RequestProblem } from "../sync/join/request.ts";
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
/** How long a code works (see Adding a device in docs/spec/self-service.md). */
const CODE_LIFETIME = Temporal.Duration.from({ minutes: 10 });
/** How long a new device waits for the person to decide on the other one. */
const CONFIRMATION_TIMEOUT_MILLISECONDS = 5 * 60_000;

/**
 * This tab's open code, while syncing runs here: its secret, until when it works, and who decides
 * on the device that comes with it. It works once.
 */
let invitation: (OpenCode & { readonly expiresAt: Temporal.Instant }) | undefined;
/** This device's key, while syncing runs in this tab. */
let runningAs: DeviceKey | undefined;

type Options = {
  /** Called whenever the status changes. */
  onStatus(status: SyncingStatus): void;
  /** Ends syncing in this tab: the engine stops, and the lock passes on. */
  readonly signal: AbortSignal;
};

/**
 * Something that cuts a wait short: the network coming back, or the tab shown again, which is when
 * the relay or another device may be reachable now.
 */
type Wake = EventTarget;

/** Waits `milliseconds`, or less once `signal` aborts or `wake` fires. */
function wait(milliseconds: number, signal: AbortSignal, wake: Wake): Promise<"waited"> {
  if (signal.aborted) return Promise.resolve("waited");

  const { promise, resolve } = Promise.withResolvers<"waited">();
  const ending = new AbortController();
  const end = (): void => {
    ending.abort();
    resolve("waited");
  };
  const timer = setTimeout(end, milliseconds);
  ending.signal.addEventListener("abort", () => {
    clearTimeout(timer);
  });
  signal.addEventListener("abort", end, { signal: ending.signal });
  wake.addEventListener("wake", end, { signal: ending.signal });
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
 * Starts this browser's node in a transport of its own, on the app's own relay: the node's key, or
 * "unreachable" or "stopped" once `signal` aborts, either with the transport stopped again.
 */
async function spawnOnce(
  secret: key.NodeSecret,
  relay: Relay,
  signal: AbortSignal,
): Promise<{ transport: Transport; self: DeviceKey } | "unreachable" | "stopped"> {
  await using cleanup = new AsyncDisposableStack();
  const transport = startTransport();
  cleanup.defer(async () => void (await transport.stop()));
  const spawned = await transport.spawn(secret, relay, [PROTOCOL], ATTEMPT_TIMEOUT_MILLISECONDS);
  if (signal.aborted) return "stopped";

  if (typeof spawned === "string") return "unreachable";

  const self = parseDeviceKey(spawned.nodeId);
  if (self === undefined) throw new Error("The transport gave a node id that isn't a key.");

  // Kept running: the caller stops it.
  cleanup.move();
  return { transport, self };
}

/**
 * Starts this browser's node, trying again while the relay can't be reached, as syncing in the
 * background does: its key, with the transport it runs in, or "stopped" once `signal` aborts. Each
 * attempt starts a new transport, so one that failed for good, such as a module that couldn't be
 * fetched offline, doesn't stay.
 */
async function spawn(
  secret: key.NodeSecret,
  relay: Relay,
  options: Options,
  wake: Wake,
): Promise<{ transport: Transport; self: DeviceKey } | "stopped"> {
  for (;;) {
    if (options.signal.aborted) return "stopped";

    // oxlint-disable-next-line no-await-in-loop -- one attempt at a time, then a wait before the next.
    const spawned = await spawnOnce(secret, relay, options.signal);
    if (spawned !== "unreachable") return spawned;

    options.onStatus("unreachable");
    // oxlint-disable-next-line no-await-in-loop -- the wait between two attempts.
    await wait(RETRY_INTERVAL_MILLISECONDS, options.signal, wake);
  }
}

/**
 * Listens, until `cleanup` ends, for the network coming back or the tab shown again, which is when
 * the relay or another device may be reachable now: each fires the wake it gives back.
 */
function listenForWake(cleanup: AsyncDisposableStack): Wake {
  const wake: Wake = new EventTarget();
  const listening = new AbortController();
  cleanup.defer(() => {
    listening.abort();
  });
  window.addEventListener(
    "online",
    () => {
      wake.dispatchEvent(new Event("wake"));
    },
    { signal: listening.signal },
  );
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState === "visible") wake.dispatchEvent(new Event("wake"));
    },
    { signal: listening.signal },
  );
  return wake;
}

/**
 * Puts this device on the group's device list, if it isn't yet: a member reached through the
 * app's own relay, named as the browser says what it is. It's an action like any other, so the
 * other devices get it with the next sync.
 */
const addToDeviceList = (self: DeviceKey, relay: Relay): ReturnType<typeof addDeviceRow> =>
  addDeviceRow(
    {
      id: self,
      identity: { relay },
      name: nameBrowser(navigator.userAgent),
      membership: { status: "member", proof: null },
    },
    Temporal.Now.instant(),
  );

/**
 * Runs the engine in this tab until `options.signal` aborts, or this device is removed from the
 * group, admitting a device that comes with this tab's open code.
 *
 * @param cleanup - What ends with syncing here: the engine joins it.
 * @param wake - Has the engine try the devices again (see `listenForWake`).
 * @param joining - The connection this device just joined on, which the engine syncs first, or the
 *   device it joined through, until that device's list arrives.
 * @returns "stopped", or "removed" once the engine said this device was removed.
 */
async function runEngine(
  cleanup: AsyncDisposableStack,
  transport: Transport,
  self: DeviceKey,
  groupId: group.GroupId,
  options: Options,
  wake: Wake,
  joining: { joinedThrough?: { peer: DeviceKey; channel: Channel }; sponsor?: DeviceKey } = {},
): Promise<"stopped" | "removed"> {
  const progress = await loadSyncProgress();
  if (progress === "newer-version") return "stopped";

  const keeper = createKeeper();
  const removal = Promise.withResolvers<"removed">();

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
    // "removed" is told once syncing is off here (see endRun), so a reload after it starts with
    // the device out of the group, not still holding the key it was removed with.
    onStatus: (status) => {
      if (status === "removed") {
        removal.resolve(status);
        return;
      }

      options.onStatus(status);
    },
    admit: (peer, channel) =>
      admit(
        {
          self,
          groupId,
          timeout: ATTEMPT_TIMEOUT_MILLISECONDS,
          readCode: () => {
            const open = invitation;
            const isOpen =
              open !== undefined &&
              Temporal.Instant.compare(Temporal.Now.instant(), open.expiresAt) < 0;
            return isOpen ? open : undefined;
          },
          useCode: (code) => {
            const isOpen =
              invitation === code &&
              Temporal.Instant.compare(Temporal.Now.instant(), invitation.expiresAt) < 0;
            if (isOpen) invitation = undefined;

            return isOpen;
          },
          addDevice: async (device) => {
            const added = await addDeviceRow(device, Temporal.Now.instant());
            if (added === "newer-version") throw new Error("A newer version runs in another tab.");

            return "added";
          },
        },
        peer,
        channel,
      ),
    ...joining,
  });
  runningAs = self;
  cleanup.defer(async () => {
    runningAs = undefined;
    invitation = undefined;
    await engine.stop();
  });
  wake.addEventListener(
    "wake",
    () => {
      engine.reach();
    },
    // Ends as syncing here does, before the engine stops.
    { signal: options.signal },
  );

  const ended = await Promise.race([waitForAbort(options.signal), removal.promise]);
  return ended === "removed" ? ended : "stopped";
}

/** The app's own relay: the origin it's served from, where the server runs the relay. */
function readOwnRelay(): Relay {
  const relay = parseRelay(new URL("/", location.origin).href);
  if (relay === undefined) throw new Error(`${location.origin} isn't a relay's address.`);

  return relay;
}

/**
 * Runs syncing in this tab until `options.signal` aborts or this device is removed. The group and
 * the key are read here, under the lock: a tab that held it before may have turned syncing off.
 *
 * @returns "stopped", "off" when this device syncs in no group (any longer), or "removed".
 */
async function run(options: Options): Promise<"stopped" | "off" | "removed"> {
  const groupId = await group.load();
  if (groupId === undefined || groupId === "unavailable") return "off";

  const secret = await key.load();
  if (secret === undefined || typeof secret === "string") return "off";

  const sponsor = await group.loadSponsor();
  const relay = readOwnRelay();
  await using cleanup = new AsyncDisposableStack();
  const wake = listenForWake(cleanup);
  const spawned = await spawn(secret, relay, options, wake);
  if (spawned === "stopped") return spawned;

  const { transport, self } = spawned;
  cleanup.defer(async () => void (await transport.stop()));
  // A device that joined is put on the list by the device it joined through. One that was
  // removed is listed already, as removed, which stays.
  const isJoined = sponsor !== undefined && sponsor !== "unavailable";
  if (!isJoined && (await addToDeviceList(self, relay)) === "newer-version") return "stopped";

  return await runEngine(
    cleanup,
    transport,
    self,
    groupId,
    options,
    wake,
    isJoined ? { sponsor } : {},
  );
}

/** What ends syncing in this tab, once it was started or joined here. */
let started: AbortSignal | undefined;

/**
 * Turns syncing off on this device once it was removed from the group, keeping its plan (see
 * Removing a device in docs/spec/self-service.md): the vault forgets the key and the group, so it
 * would join again as a new device, and the device list and progress of the group go. The vault
 * goes first: a device whose vault is empty doesn't sync, and the next group it joins or makes
 * drops what's left of the list.
 */
async function turnOff(): Promise<Result<"turned-off", "unavailable" | "newer-version">> {
  const emptied = await vault.empty();
  if (emptied === "unavailable") return emptied;

  const dropped = await dropPlan({ isPlanDropped: false });
  if (dropped === "newer-version") return dropped;

  return "turned-off";
}

/** Lets this tab start syncing again, once what was started with `signal` has ended. */
function releaseStart(signal: AbortSignal): void {
  if (started === signal) started = undefined;
}

/**
 * What the tab holding the lock does once syncing ends there, before the lock passes on: turns
 * syncing off when this device was removed, then tells it, and lets this tab start syncing again
 * later.
 */
async function endRun(ran: "stopped" | "off" | "removed", options: Options): Promise<"ended"> {
  if (ran === "removed") {
    const turnedOff = await turnOff();
    // The vault still holding the group, the next start is refused again and turns off again.
    if (turnedOff !== "turned-off") console.error("[syncing] couldn't turn syncing off", turnedOff);
  }

  // Only now may this tab start again, so a start can't run while the vault is being emptied.
  releaseStart(options.signal);

  if (ran === "removed") options.onStatus(ran);

  return "ended";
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

  // Started once per tab, until it stops: a second request would queue behind the first.
  if (started !== undefined && !started.aborted) return "started";

  started = options.signal;
  navigator.locks
    .request(LOCK_NAME, { signal: options.signal }, async () => endRun(await run(options), options))
    .catch((error: unknown) => {
      // Ended without endRun, by a mistake or by stopping while still waiting for the lock: this
      // tab may start again.
      releaseStart(options.signal);
      // Stopping while still waiting for the lock leaves the queue, which rejects the request.
      if (error instanceof DOMException && error.name === "AbortError") return;

      console.error("[syncing] syncing stopped", error);
    });
  return "started";
}

/**
 * Turns syncing on: makes the device's key, and a group of one, this device, unless it's in one
 * already, and starts syncing. Adding another device then brings it into the group. A device in no
 * group first drops the list of one it was removed from, if any, as joining does.
 */
export async function turnOn(
  options: Options,
): Promise<Result<"started", "off" | key.KeyProblem | "newer-version">> {
  const existing = await group.load();
  if (existing === "unavailable") return "unavailable";

  if (existing === undefined && (await dropPlan({ isPlanDropped: false })) === "newer-version") {
    return "newer-version";
  }

  const secret = await key.create();
  if (typeof secret === "string") return secret;

  if ((await group.create()) === "unavailable") return "unavailable";

  return start(options);
}

/**
 * Opens a code for adding a device, while syncing runs in this tab: it works once, for ten minutes,
 * and a new one replaces the last.
 *
 * @param confirm - Asks the person whether to let in the device that comes with the code.
 * @returns The code, as the text a QR code and the copy button carry, and until when it works, or
 *   "not-here" when syncing doesn't run in this tab.
 */
export function invite(
  confirm: (request: JoinRequest) => Promise<boolean>,
): Result<{ code: string; expiresAt: Temporal.Instant }, "not-here"> {
  const self = runningAs;
  if (self === undefined) return "not-here";

  const secret = joinCode.createSecret();
  const expiresAt = Temporal.Now.instant().add(CODE_LIFETIME);
  invitation = { secret, expiresAt, confirm };
  return { code: joinCode.write({ key: self, secret, relay: undefined }), expiresAt };
}

/** This device's key, while syncing runs in this tab: the list's row that is this device. */
export const readSelf = (): DeviceKey | undefined => runningAs;

/**
 * Removes a device from the group, while syncing runs in this tab: its row on the list says it's
 * removed, every device that merges that stops letting it connect, and it's told so the next time
 * it reaches one of them (see Removing a device in docs/spec/self-service.md).
 *
 * @returns "removed", also for a device removed already, or "not-here" when syncing doesn't run in
 *   this tab, "self" for this device, which would stop syncing before any other device heard of
 *   it, or "unlisted" for a device that isn't on the list.
 */
export function remove(
  device: DeviceKey,
): Promise<Result<"removed", "not-here" | "self" | "unlisted" | "newer-version">> {
  const self = runningAs;
  if (self === undefined) return Promise.resolve("not-here");

  if (device === self) return Promise.resolve("self");

  return removeDeviceRow(device, Temporal.Now.instant());
}

/** What a new device needs from the screens while it joins. */
type JoinOptions = Options & {
  /** Shows the digits the other device shows too, for the person to compare. */
  showComparison(comparison: string): void;
  /**
   * Asks what to do with the plan already here, one that is the person's own: use the group's
   * instead, or add this one's activities to it (see Joining in docs/spec/sync.md).
   */
  choosePlan(): Promise<"group" | "both">;
};

/** Why joining ended without a group. */
type JoinProblem =
  | RequestProblem
  | key.KeyProblem
  | "invalid-code"
  /** This browser's node couldn't reach the relay. */
  | "unreachable"
  /** A code for a relay other than the app's own, which the transport can't reach yet. */
  | "other-relay"
  /** This device syncs in a group already. */
  | "already-in-group"
  /** Joining was stopped before it ended. */
  | "stopped";

/**
 * Whether the plan here is one nobody chose: an example week nobody kept, or an empty plan, which
 * joining drops without asking, or "newer-version" when a newer version of the app runs.
 */
async function isPlanUnchosen(): Promise<boolean | "newer-version"> {
  const loaded = await createStore().load();
  if (loaded === "newer-version") return loaded;

  return loaded.plan.exampleLoadedAt !== null || loaded.plan.activities.length === 0;
}

/**
 * Decides what happens to the plan here, before anything is sent: "group" drops it for the
 * group's, "both" keeps it to add to the group's.
 */
async function choosePlan(options: JoinOptions): Promise<"group" | "both" | "newer-version"> {
  const isUnchosen = await isPlanUnchosen();
  if (isUnchosen === "newer-version") return isUnchosen;

  return isUnchosen ? "group" : options.choosePlan();
}

/**
 * Joins on a connection to the device the code came from, in the tab that holds syncing's lock,
 * and syncs from then on: what `join` runs once the plan here is decided.
 *
 * @param settle - Gives `join` its outcome, as soon as it's known, while syncing goes on.
 */
async function runJoin(
  read: joinCode.Invitation,
  secret: key.NodeSecret,
  plan: "group" | "both",
  options: JoinOptions,
  settle: (outcome: Result<"joined", JoinProblem>) => void,
): Promise<"stopped" | "removed"> {
  await using cleanup = new AsyncDisposableStack();
  const wake = listenForWake(cleanup);
  // Joining, which a person waits for, tries the relay once.
  const spawned = await spawnOnce(secret, readOwnRelay(), options.signal);
  if (typeof spawned === "string") {
    settle(spawned);
    return "stopped";
  }

  const { transport, self } = spawned;
  cleanup.defer(async () => void (await transport.stop()));

  const channel = await createLink(transport).connect(read.key, ATTEMPT_TIMEOUT_MILLISECONDS);
  if (typeof channel === "string") {
    settle(channel === "newer-version" ? channel : "no-answer");
    return "stopped";
  }

  cleanup.defer(() => channel.close());
  const joined = await request(
    {
      self,
      inviting: read.key,
      secret: read.secret,
      name: nameBrowser(navigator.userAgent),
      relay: readOwnRelay(),
      timeout: CONFIRMATION_TIMEOUT_MILLISECONDS,
      showComparison: (comparison) => {
        options.showComparison(comparison);
      },
    },
    channel,
  );
  if (typeof joined === "string") {
    settle(joined);
    return "stopped";
  }

  // The device list and the progress of another group never carry over; the plan does, if chosen.
  const dropped = await dropPlan({ isPlanDropped: plan === "group" });
  if (dropped === "newer-version") {
    settle(dropped);
    return "stopped";
  }

  const kept = await group.keep(joined.groupId, read.key);
  if (kept === "unavailable") {
    settle(kept);
    return "stopped";
  }

  settle("joined");
  return await runEngine(cleanup, transport, self, joined.groupId, options, wake, {
    joinedThrough: { peer: read.key, channel },
  });
}

/**
 * Joins a group with a code another device shows, and syncs from then on. A plan already here is
 * dropped when nobody chose it, otherwise the person decides first, before anything is sent.
 *
 * @returns "joined" once the other device let this one in, or why not.
 */
export async function join(
  text: string,
  options: JoinOptions,
): Promise<Result<"joined", JoinProblem>> {
  const read = joinCode.read(text);
  if (typeof read === "string") return read;

  if (read.relay !== undefined && read.relay !== readOwnRelay()) return "other-relay";

  const existing = await group.load();
  if (existing === "unavailable") return "unavailable";

  if (existing !== undefined) return "already-in-group";

  const plan = await choosePlan(options);
  if (plan === "newer-version") return plan;

  const secret = await key.create();
  if (typeof secret === "string") return secret;

  const { promise: outcome, resolve } = Promise.withResolvers<Result<"joined", JoinProblem>>();
  // Joined, syncing runs in this tab from then on, as if it was started here. `outcome` is only
  // ever resolved, so the chain can't fail.
  void outcome.then((settled) => {
    if (settled === "joined") started = options.signal;

    return settled;
  });
  navigator.locks
    .request(LOCK_NAME, { signal: options.signal }, async () =>
      endRun(await runJoin(read, secret, plan, options, resolve), options),
    )
    .catch((error: unknown) => {
      // Ended without endRun: this tab may start again.
      releaseStart(options.signal);
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        console.error("[syncing] joining failed", error);
      }

      resolve("stopped");
    })
    // Whatever way the lock's work ended, join gives an answer: the first one given stands.
    .finally(() => {
      resolve("stopped");
    });
  return outcome;
}
