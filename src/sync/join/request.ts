/**
 * The side of joining on the new device (see Adding a device in docs/spec/self-service.md): on a
 * connection to the key it read from the code, which the transport proved, it sends its name, its
 * relay and its proof, shows the comparison digits, and waits while the person decides on the
 * other device.
 */
import type { DeviceKey, DeviceName, Relay } from "../../device/index.ts";
import type { Result } from "../../result.ts";
import type { Channel } from "../engine.ts";
import type { GroupId } from "../group.ts";
import { PROTOCOL_VERSION, parseMessage, type DeclinedMessage } from "../message.ts";
import { compare, sign } from "./proof.ts";

/** Why joining ended without a group. */
export type RequestProblem =
  | DeclinedMessage["reason"]
  /** No answer in time, or the connection ended, or the answer wasn't one. */
  | "no-answer"
  /** The other device runs a newer version of the app. */
  | "newer-version";

export type RequestOptions = {
  readonly self: DeviceKey;
  /** The key and the secret the code holds. */
  readonly inviting: DeviceKey;
  readonly secret: Uint8Array<ArrayBuffer>;
  readonly name: DeviceName;
  readonly relay: Relay;
  /** How long to wait for the person to decide, in milliseconds. */
  readonly timeout: number;
  /** Shows the digits the other device shows too, for the person to compare. */
  showComparison(comparison: string): void;
};

/**
 * Asks to join on a connection to the device the code came from.
 *
 * @returns The group this device is in from now on, or why not.
 */
export async function request(
  options: RequestOptions,
  channel: Channel,
): Promise<Result<{ groupId: GroupId }, RequestProblem>> {
  const keys = { inviting: options.inviting, joining: options.self };
  const sent = await channel.send(
    {
      type: "join",
      version: PROTOCOL_VERSION,
      name: options.name,
      relay: options.relay,
      proof: await sign(options.secret, keys),
    },
    options.timeout,
  );
  if (sent !== "sent") return "no-answer";

  options.showComparison(await compare(keys));
  const received = await channel.receive(options.timeout);
  if (received === "newer-version") return received;

  if (typeof received === "string") return "no-answer";

  const answer = parseMessage(received.message);
  if (answer === "newer-version") return answer;

  if (typeof answer === "string") return "no-answer";

  if (answer.type === "declined") return answer.reason;

  return answer.type === "admitted" ? { groupId: answer.groupId } : "no-answer";
}
