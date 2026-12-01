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

export type AdmitOptions = {
  readonly self: DeviceKey;
  readonly groupId: GroupId;
  /** How long to wait for the `Join`, in milliseconds. */
  readonly timeout: number;
  /** The secret of this device's open code, or undefined when none is open or it expired. */
  readSecret(): Uint8Array<ArrayBuffer> | undefined;
  /** Uses the open code up: it works once, whether the person lets the device in or not. */
  useSecret(): void;
  /** Asks the person whether to let the device in. */
  confirm(request: JoinRequest): Promise<boolean>;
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
  void (await channel.send({ type: "declined", reason }, timeout));
  return "declined";
}

/**
 * Decides on a connection from a device that isn't on the list (the engine's `admit`).
 *
 * @returns "admitted" once the device is on the list and knows it, or "declined".
 */
export async function admit(
  options: AdmitOptions,
  peer: DeviceKey,
  channel: Channel,
): Promise<"admitted" | "declined"> {
  const received = await channel.receive(options.timeout);
  if (typeof received === "string") return "declined";

  const message = parseMessage(received.message);
  if (typeof message === "string" || message.type !== "join") return "declined";

  const secret = options.readSecret();
  const keys = { inviting: options.self, joining: peer };
  const isProven = secret !== undefined && (await verify(secret, keys, message.proof));
  if (!isProven) return decline(channel, "invalid-code", options.timeout);

  options.useSecret();
  const isConfirmed = await options.confirm({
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
