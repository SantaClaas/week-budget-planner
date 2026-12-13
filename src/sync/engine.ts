// The sync engine: the edge around the protocol's state machine (./protocol.ts), for one device (see
// Finding each other in docs/spec/self-service.md). It connects to every other device on the list,
// answers the ones that connect to it, feeds what happens into the state machine, and carries out
// what comes back: messages on the connections, merges and progress into storage. The transport and
// the storage come in as a `Link` and a `Keeper`, so the engine imports neither, and two engines can
// run against each other in a test.
import type { DeviceKey } from "../device/index.ts";
import type { Change, Rows } from "../merge/index.ts";
import type { Result } from "../result.ts";
import type { GroupId } from "./group.ts";
import type { Droppable } from "./marker.ts";
import type { Message } from "./message.ts";
import { NO_CHANGE, collectSince, type ChangeNumber, type Origins } from "./origin.ts";
import {
  createProtocolState,
  stepProtocol,
  type PeerProgress,
  type ProtocolEffect,
  type ProtocolInput,
  type ProtocolState,
  type StepResult,
} from "./protocol.ts";

/** Why a call on a connection gave nothing: what the engine decides on. */
export type ChannelProblem =
  /** No answer within the deadline. The connection may still be fine. */
  | "timeout"
  /** The other side finished, or the connection broke or was closed. */
  | "closed"
  /** The other side runs a newer version of the app. */
  | "newer-version";

/** One connection to another device, carrying whole messages. */
export type Channel = {
  /** Sends one message. */
  send(message: Message, timeout: number): Promise<Result<"sent", ChannelProblem>>;
  /**
   * The next message, as it was decoded, for the state machine to check strictly. "newer-version"
   * for one from a newer app; "closed" once the other side finished.
   */
  receive(timeout: number): Promise<Result<{ readonly message: unknown }, ChannelProblem>>;
  close(): Promise<void>;
};

/** What the engine needs of the transport: connections to other devices, by their keys. */
export type Link = {
  /** Connects to another device. Any problem means it isn't reachable now. */
  connect(peer: DeviceKey, timeout: number): Promise<Result<Channel, ChannelProblem>>;
  /**
   * Waits for another device to connect, which the transport proved is `peer`. "closed" once the
   * link is stopped, and nothing will connect again.
   */
  accept(timeout: number): Promise<Result<{ peer: DeviceKey; channel: Channel }, ChannelProblem>>;
};

/** The rows as they are stored, with what a device keeps for syncing. */
export type Stored = { rows: Rows; origins: Origins; counter: ChangeNumber };

/** A merge to save: `persist-merge` from the state machine. */
type Merged = Extract<ProtocolEffect, { type: "persist-merge" }>;

/** What the engine needs of the storage. */
export type Keeper = {
  /**
   * Runs `work` with the rows as stored, while no save can land, so what it writes is made on the
   * rows as they are (the save lock at the full level).
   */
  hold<Value>(work: (stored: Stored) => Promise<Value>): Promise<Value>;
  /** Saves a merge. Only called inside `hold`. */
  saveMerge(merged: Merged, now: Temporal.Instant): Promise<"saved">;
  saveProgress(peer: DeviceKey, progress: PeerProgress): Promise<"saved">;
  /**
   * Deletes the deletion markers every other device has, which the rows as stored still hold. Only
   * called inside `hold`.
   */
  dropMarkers(markers: Droppable): Promise<"dropped">;
  /** Tells every tab that the plan changed, as a save in another tab does. */
  announce(): void;
  /**
   * Calls back when something saved an action, in any tab.
   * @mustUse Gives back the function that stops it.
   */
  onLocalChange(callback: () => void): () => void;
};

/**
 * What the engine says about syncing (see What the person does in docs/spec/self-service.md):
 * - "alone": no other device is connected, whether none is online or none could be reached.
 * - "syncing": connected, and a connected device hasn't confirmed all of this one's changes yet.
 * - "in-step": connected, and every connected device has confirmed every change it's owed.
 * - "removed": this device was removed from the group, so syncing is off and the plan stays.
 * - "newer-version": another device runs a newer app, which this one has to reload to sync with.
 */
export type EngineStatus = "alone" | "syncing" | "in-step" | "removed" | "newer-version";

export type EngineOptions = {
  readonly self: DeviceKey;
  readonly groupId: GroupId;
  readonly link: Link;
  readonly keeper: Keeper;
  /** How far this device and each other have each other's changes, as stored. */
  readonly progress: ReadonlyMap<DeviceKey, PeerProgress>;
  /** The deadline of an attempt to connect and of each message sent, in milliseconds. */
  readonly attemptTimeout: number;
  /** How long a wait for the next message or connection may be before it's started again. */
  readonly waitTimeout: number;
  /** How often to try the devices that aren't connected, in milliseconds. */
  readonly retryInterval: number;
  /**
   * Decides on a connection from a device that isn't on the list, which may be a new one joining
   * with a code (src/sync/join/admit.ts). It has the connection to itself until it gives back
   * "admitted", once the device is on the list, and the engine syncs on it from then on; anything
   * else closes it. Without it, such a connection is closed.
   */
  admit?(peer: DeviceKey, channel: Channel): Promise<"admitted" | "declined" | "newer-version">;
  /**
   * The connection this device just joined the group on, to the device that let it in, which the
   * engine syncs on first (src/sync/join/request.ts). That device counts as in the group until
   * the list it sends holds its row.
   */
  readonly joinedThrough?: { readonly peer: DeviceKey; readonly channel: Channel };
  /**
   * The device this one joined through, when the list it sends hasn't arrived yet, as after a
   * reload between joining and the first rows: it counts as in the group, and is reached for,
   * until the list holds its row. `joinedThrough` implies it.
   */
  readonly sponsor?: DeviceKey;
  /**
   * Calls back every `milliseconds`.
   * @mustUse Gives back the function that stops it.
   */
  repeat(milliseconds: number, callback: () => void): () => void;
  /** The time now, which a merge's new rows are created at. */
  readNow(): Temporal.Instant;
  /** Calls back when the status changes. */
  onStatus(status: EngineStatus): void;
};

export type Engine = {
  /** Tries every device that isn't connected, now: when the network comes back, or the tab shows. */
  reach(): void;
  /** Closes every connection and stops trying. */
  stop(): Promise<"stopped">;
};

/** One open connection, and which side opened it. */
type Connection = {
  readonly channel: Channel;
  readonly opener: DeviceKey;
  /** Each message waits for the one before it, so they leave in order. */
  outbox: Promise<unknown>;
  /** Whether this device told the other one it's not in the group, which then closes. */
  isRefused: boolean;
  /** Settles once nothing reads from the connection any more: the other device closed it, or listening ended. */
  readonly ended: Promise<"ended">;
  /** Settles `ended`. */
  end(): void;
};

/** A new connection, with nothing sent or refused yet. */
function createConnection(channel: Channel, opener: DeviceKey): Connection {
  const { promise, resolve } = Promise.withResolvers<"ended">();
  return {
    channel,
    opener,
    outbox: Promise.resolve(),
    isRefused: false,
    ended: promise,
    end: () => {
      resolve("ended");
    },
  };
}

/**
 * Which of two connections between the same two devices both keep, when each opened one at once:
 * the one the lower key opened. Both sides decide the same without a word, so one is left.
 */
const isKept = (candidate: DeviceKey, other: DeviceKey): boolean => candidate < other;

/** Whether a change holds no row: nothing is owed. */
const isEmpty = (change: Change): boolean =>
  change.activities.length === 0 &&
  change.blocks.length === 0 &&
  change.settings === null &&
  change.devices.length === 0;

/** Whether a device is on the list and not removed: one to connect to. */
const isMember = (rows: Rows, device: DeviceKey): boolean => {
  const status = rows.devices.get(device)?.membership.value.status;
  return status !== undefined && status !== "removed";
};

/** The sponsor the state machine starts with: the one joined through, or the one given. */
function readSponsor(options: EngineOptions): { sponsor?: DeviceKey } {
  const sponsor = options.joinedThrough?.peer ?? options.sponsor;
  return sponsor === undefined ? {} : { sponsor };
}

/** Starts the engine: it reads the stored rows, then answers and tries the other devices. */
export function start(options: EngineOptions): Engine {
  const { self, link, keeper } = options;
  const connections = new Map<DeviceKey, Connection>();
  /** Connections to devices told they're not in the group, until those devices close them. */
  const refusing = new Set<Connection>();
  const attempts = new Set<DeviceKey>();
  let state: ProtocolState | undefined;
  let status: EngineStatus | undefined;
  let isStopped = false;
  let queue: Promise<unknown> = Promise.resolve();

  /** Runs tasks one at a time, in order, so each step sees the state the one before left. */
  function runInOrder(task: () => unknown): void {
    queue = queue.then(task).catch((error: unknown) => {
      console.error("[sync] a step failed", error);
    });
  }

  function reportStatus(): void {
    if (state === undefined) return;

    const current = state;
    const readNext = (): EngineStatus => {
      if (current.status === "removed") return "removed";

      if (status === "newer-version") return status;

      const ready = current.peers.entries().filter(([, peer]) => peer.phase === "ready");
      const peers = ready.toArray();
      if (peers.length === 0) return "alone";

      const isEveryConfirmed = peers.every(([peer]) => {
        const delivered = current.progress.get(peer)?.delivered ?? NO_CHANGE;
        return isEmpty(collectSince(current.rows, current.origins, delivered, peer));
      });
      return isEveryConfirmed ? "in-step" : "syncing";
    };
    const next = readNext();
    if (next === status) return;

    status = next;
    options.onStatus(next);
  }

  /**
   * Lets go of a connection that is no longer the one kept for its device. One whose device was
   * told it's not in the group closes once that device closed it on its end, or listening on it
   * ended: of two devices, only the one that receives last can know everything arrived, since a
   * device may drop what it received but hadn't read yet when the other side closes.
   */
  function releaseConnection(peer: DeviceKey, connection: Connection): void {
    if (connections.get(peer) === connection) connections.delete(peer);

    if (!connection.isRefused) {
      void connection.channel.close();
      return;
    }

    refusing.add(connection);
    const closeAfterRefusal = async (): Promise<"closed"> => {
      await connection.outbox;
      await connection.ended;
      refusing.delete(connection);
      await connection.channel.close();
      return "closed";
    };
    void closeAfterRefusal();
  }

  /** Feeds the state machine one input and carries out what it gives back, except the storage. */
  function step(input: ProtocolInput): readonly ProtocolEffect[] {
    if (state === undefined) return [];

    const result: StepResult = stepProtocol(state, input);
    state = result.state;
    return result.effects;
  }

  /**
   * Sends a message after the ones before it. A connection that can't take it is closed, which ends
   * its `listen`, and that tells the state machine.
   */
  function send(peer: DeviceKey, message: Message): void {
    const connection = connections.get(peer);
    if (connection === undefined) return;

    if (message.type === "refused") connection.isRefused = true;

    const deliver = async (): Promise<"sent" | "closed"> => {
      const sent = await connection.channel.send(message, options.attemptTimeout);
      if (sent === "sent") return sent;

      await connection.channel.close();
      return "closed";
    };
    connection.outbox = connection.outbox.then(deliver);
  }

  /**
   * Carries out one effect that doesn't touch the storage's rows. A merge is saved where it was made,
   * under the keeper's hold (see `receive`), so it never reaches here.
   */
  async function applyEffect(effect: ProtocolEffect): Promise<void> {
    switch (effect.type) {
      case "send":
        send(effect.peer, effect.message);
        break;
      case "close": {
        const connection = connections.get(effect.peer);
        if (connection !== undefined) releaseConnection(effect.peer, connection);

        break;
      }
      case "persist-progress":
        await keeper.saveProgress(effect.peer, effect.progress);
        break;
      case "persist-merge":
      case "drop-markers":
        // Saved under the hold where the step was made, before the other effects.
        break;
      case "sync-disabled":
        // The state machine's status says "removed", which reportStatus reads.
        break;
      case "reload-needed":
        status = "newer-version";
        options.onStatus(status);
        break;
    }
  }

  async function applyEffects(effects: readonly ProtocolEffect[]): Promise<void> {
    // oxlint-disable-next-line no-await-in-loop -- in order: a progress is saved before what follows relies on it.
    for (const effect of effects) await applyEffect(effect);

    reportStatus();
  }

  /** Closes a connection whose device left the state machine's connections. */
  function disconnect(peer: DeviceKey): void {
    const connection = connections.get(peer);
    if (connection !== undefined) releaseConnection(peer, connection);

    for (const effect of step({ type: "disconnected", peer })) void applyEffect(effect);
  }

  /**
   * Deletes the markers a step dropped from the rows as stored, inside the keeper's hold. If that
   * fails, they stay stored, and the state machine finds them again once it's brought up to the
   * stored rows, so nothing is lost but the space for now.
   */
  async function keepDropped(effects: readonly ProtocolEffect[]): Promise<void> {
    for (const effect of effects) {
      if (effect.type !== "drop-markers") continue;

      try {
        // oxlint-disable-next-line no-await-in-loop -- one step drops markers at most once.
        await keeper.dropMarkers(effect.markers);
      } catch (error) {
        console.error("[sync] deletion markers couldn't be dropped", error);
      }
    }
  }

  /** Brings the state machine up to the rows as stored: a save made since is sent on. */
  const updateFromStored = (stored: Stored): readonly ProtocolEffect[] =>
    step({ type: "local-change", ...stored });

  /** Brings the state machine up to the rows as stored, under the keeper's hold. */
  const refresh = (): Promise<readonly ProtocolEffect[]> =>
    keeper.hold(async (stored) => {
      const effects = updateFromStored(stored);
      await keepDropped(effects);
      return effects;
    });

  /**
   * Feeds a received message to the state machine on the rows as stored, holding them so no save
   * lands before the merge is written. If the merge can't be saved, the state goes back to the
   * stored rows, and the connection is closed, so the device sends it again when they reconnect.
   */
  async function receive(peer: DeviceKey, message: unknown): Promise<void> {
    const after = await keeper.hold(async (stored) => {
      const refreshed = updateFromStored(stored);
      await keepDropped(refreshed);
      const before = state;
      const effects = step({ type: "received", peer, message });
      const merged = effects.find((effect): effect is Merged => effect.type === "persist-merge");
      if (merged === undefined) {
        await keepDropped(effects);
        return [...refreshed, ...effects];
      }

      let saved: "saved" | "failed";
      try {
        saved = await keeper.saveMerge(merged, options.readNow());
      } catch (error) {
        console.error("[sync] a merge couldn't be saved", error);
        saved = "failed";
      }

      if (saved === "saved") {
        await keepDropped(effects);
        return [...refreshed, ...effects];
      }

      state = before;
      return [...refreshed, { type: "close", peer } satisfies ProtocolEffect];
    });
    await applyEffects(after);
    if (after.some((effect) => effect.type === "persist-merge")) keeper.announce();
  }

  /** Tells the state machine that a connection ended, and why. */
  async function endConnection(
    peer: DeviceKey,
    connection: Connection,
    problem: "closed" | "newer-version",
  ): Promise<void> {
    if (problem === "newer-version") await applyEffects([{ type: "reload-needed" }]);

    if (connections.get(peer) === connection) disconnect(peer);

    reportStatus();
  }

  /**
   * Reads messages until the connection ends, handing each to the queue. On a connection to a device
   * told it's not in the group, it goes on reading, and drops what arrives, until that device
   * closes it or one wait has passed since it was let go, however many messages arrive meanwhile:
   * a message the device sent before it read the refusal is still on its way, and closing as it
   * arrives could drop the refusal before the device reads it.
   */
  async function readMessages(peer: DeviceKey, connection: Connection): Promise<void> {
    let deadline: number | undefined;
    for (;;) {
      if (isStopped) return;

      const isLetGo = connections.get(peer) !== connection;
      if (isLetGo && !connection.isRefused) return;

      deadline ??= isLetGo ? performance.now() + options.waitTimeout : undefined;
      const wait = deadline === undefined ? options.waitTimeout : deadline - performance.now();
      if (wait <= 0) return;

      // oxlint-disable-next-line no-await-in-loop -- messages are read one after another, in order.
      const received = await connection.channel.receive(wait);
      const isCurrent = connections.get(peer) === connection;
      if (received === "closed" || received === "newer-version") {
        if (isCurrent) runInOrder(() => endConnection(peer, connection, received));

        return;
      }

      if (received === "timeout" && !isCurrent) return;

      if (received !== "timeout" && isCurrent) runInOrder(() => receive(peer, received.message));
    }
  }

  /** Listens on a connection until it ends, then says so through `ended`. */
  async function listen(peer: DeviceKey, connection: Connection): Promise<void> {
    await readMessages(peer, connection);
    connection.end();
  }

  /**
   * Lets a device that isn't on the list try to join, outside the queue, since it waits for the
   * person to confirm. Once it's admitted, the state is brought up to the rows that now list it,
   * and the connection is taken like any other.
   *
   * @param take - Takes the connection once the device is on the list: `takeConnection`, passed in
   *   since it calls this function in turn.
   */
  async function admitStranger(
    peer: DeviceKey,
    channel: Channel,
    take: (peer: DeviceKey, channel: Channel, opener: DeviceKey) => void,
  ): Promise<void> {
    let admitted: "admitted" | "declined" | "newer-version";
    try {
      admitted = (await options.admit?.(peer, channel)) ?? "declined";
    } catch (error) {
      console.error("[sync] a device's request to join failed", error);
      admitted = "declined";
    }

    if (admitted !== "admitted" || isStopped) {
      await channel.close();
      // The device asking runs a newer app, which this one has to reload to sync with.
      if (admitted === "newer-version" && !isStopped)
        runInOrder(() => applyEffects([{ type: "reload-needed" }]));

      return;
    }

    runInOrder(async () => {
      const effects = await refresh();
      await applyEffects(effects);
      take(peer, channel, peer);
    });
  }

  /**
   * Takes a new connection to a device, unless one is kept already: of two, the one the lower key
   * opened stays (see `isKept`).
   */
  function takeConnection(peer: DeviceKey, channel: Channel, opener: DeviceKey): void {
    // Only a key the list doesn't hold at all may be joining. A removed device's row is there, and
    // the state machine tells it so.
    const isStranger =
      state !== undefined &&
      state.status !== "removed" &&
      !state.rows.devices.has(peer) &&
      peer !== state.sponsor;
    if (isStranger && opener === peer && options.admit !== undefined && !isStopped) {
      void admitStranger(peer, channel, takeConnection);
      return;
    }

    const existing = connections.get(peer);
    const isNewKept = existing === undefined || isKept(opener, existing.opener);
    if (isStopped || !isNewKept) {
      void channel.close();
      return;
    }

    if (existing !== undefined) disconnect(peer);

    const connection = createConnection(channel, opener);
    connections.set(peer, connection);
    const effects = step({ type: "connected", peer });
    runInOrder(() => applyEffects(effects));
    // Listens even when the effects let the connection go already: a refused device's connection
    // stays open until it closed it (see readMessages).
    void listen(peer, connection);
  }

  async function attempt(peer: DeviceKey): Promise<void> {
    attempts.add(peer);
    const connected = await link.connect(peer, options.attemptTimeout);
    attempts.delete(peer);
    if (typeof connected === "string") return;

    runInOrder(() => {
      takeConnection(peer, connected, self);
    });
  }

  function reach(): void {
    runInOrder(() => {
      if (state === undefined || isStopped || state.status === "removed") return;

      // The sponsor counts only until its row arrives: from then on the list says what it is.
      const { sponsor } = state;
      const unlistedSponsor =
        sponsor !== undefined && !state.rows.devices.has(sponsor) ? sponsor : undefined;
      const peers = new Set(state.rows.devices.keys());
      if (unlistedSponsor !== undefined) peers.add(unlistedSponsor);

      for (const peer of peers) {
        const isWanted =
          peer !== self &&
          (isMember(state.rows, peer) || peer === unlistedSponsor) &&
          !connections.has(peer) &&
          !attempts.has(peer);
        if (isWanted) void attempt(peer);
      }
    });
  }

  /** Answers the devices that connect, until the engine or the link stops. */
  async function answer(): Promise<void> {
    for (;;) {
      if (isStopped) return;

      // oxlint-disable-next-line no-await-in-loop -- one connection is taken at a time.
      const accepted = await link.accept(options.waitTimeout);
      if (accepted === "closed") return;

      if (typeof accepted === "string") continue;

      runInOrder(() => {
        takeConnection(accepted.peer, accepted.channel, accepted.peer);
      });
    }
  }

  runInOrder(async () => {
    const stored = await keeper.hold((rows) => Promise.resolve(rows));
    state = createProtocolState({
      ...stored,
      self,
      groupId: options.groupId,
      progress: options.progress,
      ...readSponsor(options),
    });
    reportStatus();
  });
  if (options.joinedThrough !== undefined) {
    const { peer, channel } = options.joinedThrough;
    runInOrder(() => {
      takeConnection(peer, channel, self);
    });
  }

  void answer();
  reach();
  const stopRepeating = options.repeat(options.retryInterval, reach);
  const stopListening = keeper.onLocalChange(() => {
    runInOrder(async () => {
      const effects = await refresh();
      await applyEffects(effects);
    });
  });

  return {
    reach,
    async stop() {
      isStopped = true;
      stopRepeating();
      stopListening();
      await queue;
      const open = [...connections.values(), ...refusing];
      await Promise.all(open.map((connection) => connection.channel.close()));
      connections.clear();
      refusing.clear();
      return "stopped";
    },
  };
}
