/**
 * The side of joining on the device that's in (see Adding a device in docs/spec/self-service.md):
 * a device that isn't on the list connected, maybe with this device's code. It has to send a
 * `Join` first, with a proof that it read the code, made for these two keys. If the proof holds
 * and the code is open, the code is used up, the person sees the device's name and the comparison
 * digits and decides, and a device they let in goes on the list before it's told so.
 */
import type { DeviceKey } from "../../device/index.ts";
import type { DeviceValues } from "../../merge/change.ts";
import type { Channel } from "../engine.ts";
import type { GroupId } from "../group.ts";
import { parseMessage, type DeclinedMessage } from "../message.ts";
import { compare, verify } from "./proof.ts";

/** What a device asking to join shows the person, who decides whether to let it in. */
export type JoinRequest = { readonly name: DeviceValues["name"]; readonly comparison: string };

/** An open code of this device's: its secret, and who decides on the device that comes with it. */
export type OpenCode = {
  readonly secret: Uint8Array<ArrayBuffer>;
  /** Asks the person whether to let the device in. */
  confirm(request: JoinRequest): Promise<boolean>;
};

export type AdmitOptions = {
  readonly self: DeviceKey;
  readonly groupId: GroupId;
  /** How long to wait for the `Join` and for each message sent, in milliseconds. */
  readonly timeout: number;
  /** This device's open code, or undefined when none is open or it expired. */
  readCode(): OpenCode | undefined;
  /**
   * Uses this exact code up, if it's still the open one, and says whether it was: it works once,
   * whether the person lets the device in or not, and one that another connection used meanwhile,
   * or that a newer code replaced, doesn't let a second device try.
   */
  useCode(code: OpenCode): boolean;
  /** Puts the device on the list, as an action this device saves and sends on. */
  addDevice(device: DeviceValues): Promise<"added">;
};

/** Tells the device it wasn't let in. */
async function decline(
  channel: Channel,
  reason: DeclinedMessage["reason"],
  timeout: number,
): Promise<"declined"> {
  // Declined either way: whether the message arrives changes nothing on this side.
  const sent = await channel.send({ type: "declined", reason }, timeout);
  // The device asking closes once it read why, and only then is the connection closed here: a
  // device may drop what it received but hadn't read yet when the other side closes.
  if (sent === "sent") void (await channel.receive(timeout));

  return "declined";
}

/**
 * Decides on a connection from a device the list doesn't hold (the engine's `admit`).
 *
 * @returns "admitted" once the device is on the list and knows it, "newer-version" when it runs a
 *   newer app, which this one has to reload to talk to, or "declined".
 */
export async function admit(
  options: AdmitOptions,
  peer: DeviceKey,
  channel: Channel,
): Promise<"admitted" | "declined" | "newer-version"> {
  const received = await channel.receive(options.timeout);
  if (received === "newer-version") return received;

  if (typeof received === "string") return "declined";

  const message = parseMessage(received.message);
  if (message === "newer-version") return message;

  if (typeof message === "string" || message.type !== "join") return "declined";

  const code = options.readCode();
  const keys = { inviting: options.self, joining: peer };
  const isProven = code !== undefined && (await verify(code.secret, keys, message.proof));
  // Claimed after the check, which waits: only if it's still the open code.
  if (!isProven || !options.useCode(code)) {
    return decline(channel, "invalid-code", options.timeout);
  }

  const isConfirmed = await code.confirm({
    name: message.name,
    comparison: await compare(keys),
  });
  if (!isConfirmed) return decline(channel, "not-confirmed", options.timeout);

  await options.addDevice({
    id: peer,
    identity: { relay: message.relay },
    name: message.name,
    membership: { status: "member", proof: null },
  });
  const sent = await channel.send({ type: "admitted", groupId: options.groupId }, options.timeout);
  return sent === "sent" ? "admitted" : "declined";
}
