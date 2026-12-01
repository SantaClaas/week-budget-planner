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
import {
  create as createStore,
  createKeeper,
  dropPlan,
  loadSyncProgress,
  saveDeviceRow,
} from "../storage/database.ts";
import {
  start as startEngine,
  type Channel,
  type EngineStatus,
  type Keeper,
} from "../sync/engine.ts";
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
 * Starts this browser's node on the relay of the app's own origin, and gives back its key.
 *
 * @param isRetried - Whether to try again every few minutes while the relay can't be reached, as
 *   syncing in the background does; joining, which a person waits for, tries once.
 * @returns The key, "unreachable" after one attempt that isn't retried, or "stopped" once
 *   `signal` aborts.
 */
async function spawn(
  transport: Transport,
  secret: key.NodeSecret,
  options: Options,
  isRetried: boolean,
): Promise<DeviceKey | "unreachable" | "stopped"> {
  for (;;) {
    if (options.signal.aborted) return "stopped";

    // oxlint-disable-next-line no-await-in-loop -- one attempt at a time, then a wait before the next.
    const spawned = await transport.spawn(
      secret,
      location.origin,
      [PROTOCOL],
      ATTEMPT_TIMEOUT_MILLISECONDS,
    );
    if (typeof spawned !== "string") {
      const self = parseDeviceKey(spawned.nodeId);
      if (self === undefined) throw new Error(`The transport gave a node id that isn't a key.`);

      return self;
    }

    options.onStatus("unreachable");
    if (!isRetried) return "unreachable";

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

/**
 * Runs the engine in this tab until `options.signal` aborts, admitting a device that comes with
 * this tab's open code.
 *
 * @param cleanup - What ends with syncing here: the engine and the listeners join it.
 * @param joinedThrough - The connection this device just joined on, which the engine syncs first.
 */
async function runEngine(
  cleanup: AsyncDisposableStack,
  transport: Transport,
  self: DeviceKey,
  groupId: group.GroupId,
  options: Options,
  joining: { joinedThrough?: { peer: DeviceKey; channel: Channel }; sponsor?: DeviceKey } = {},
): Promise<"stopped"> {
  const keeper = createKeeper();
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
            const saved = await saveDeviceRow(device, Temporal.Now.instant());
            if (saved === "newer-version") throw new Error("A newer version runs in another tab.");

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

/** The app's own relay: the origin it's served from, where the server runs the relay. */
function readOwnRelay(): Relay {
  const relay = parseRelay(new URL("/", location.origin).href);
  if (relay === undefined) throw new Error(`${location.origin} isn't a relay's address.`);

  return relay;
}

/** Runs syncing in this tab until `options.signal` aborts. */
async function run(
  secret: key.NodeSecret,
  groupId: group.GroupId,
  sponsor: DeviceKey | undefined,
  options: Options,
): Promise<"stopped"> {
  await using cleanup = new AsyncDisposableStack();
  const transport = startTransport();
  cleanup.defer(async () => void (await transport.stop()));
  const self = await spawn(transport, secret, options, true);
  if (self === "stopped" || self === "unreachable") return "stopped";

  // A device that joined is put on the list by the device it joined through.
  if (sponsor === undefined) await addToDeviceList(createKeeper(), self, readOwnRelay());

  return await runEngine(
    cleanup,
    transport,
    self,
    groupId,
    options,
    sponsor === undefined ? {} : { sponsor },
  );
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

  const sponsor = await group.loadSponsor();
  navigator.locks
    .request(LOCK_NAME, { signal: options.signal }, () =>
      run(secret, groupId, sponsor === "unavailable" ? undefined : sponsor, options),
    )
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
): Promise<"stopped"> {
  await using cleanup = new AsyncDisposableStack();
  const transport = startTransport();
  cleanup.defer(async () => void (await transport.stop()));
  const self = await spawn(transport, secret, options, false);
  if (self === "stopped" || self === "unreachable") {
    settle(self === "stopped" ? "stopped" : "unreachable");
    return "stopped";
  }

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
  return await runEngine(cleanup, transport, self, joined.groupId, options, {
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
  navigator.locks
    .request(LOCK_NAME, { signal: options.signal }, () =>
      runJoin(read, secret, plan, options, resolve),
    )
    .catch((error: unknown) => {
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
