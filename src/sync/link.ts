// The sync engine's link on the transport (src/transport/index.ts): a connection per device for the
// sync protocol, with one stream on it, both ways. Each message is the codec's bytes (see The layout
// in docs/spec/sync.md) in a frame of its own, so the stream says where each one ends.
import { parseDeviceKey, type DeviceKey } from "../device/index.ts";
import type { Result } from "../result.ts";
import type { Problem, Transport } from "../transport/index.ts";
import type { Channel, ChannelProblem, Link } from "./engine.ts";

/**
 * The protocol's name on the transport. It carries no version: `Hello` does, so an older app still
 * connects, and can say that a newer version is needed instead of failing to connect.
 */
export const PROTOCOL = "week-budget-planner/sync";

/**
 * The most bytes one message may take: a snapshot with every deletion marker is a few hundred
 * kilobytes (see The envelope in docs/spec/sync.md), so this leaves room and still refuses a frame
 * that would only fill memory.
 */
const MESSAGE_LIMIT = 8 * 1024 * 1024;

/** The transport's calls the link uses. */
type Calls = Pick<
  Transport,
  | "connect"
  | "accept"
  | "open"
  | "acceptStream"
  | "sendFrame"
  | "receiveFrame"
  | "encodeMessage"
  | "decodeMessage"
>;

type Handle = AsyncDisposable;

const PROBLEMS: ReadonlySet<string> = new Set<Problem>([
  "timeout",
  "unreachable",
  "closed",
  "invalid",
  "newer-version",
  "unavailable",
]);

/** Whether the codec gave back a problem rather than a message's JSON, which is never one. */
const isProblem = (decoded: string): decoded is Problem => PROBLEMS.has(decoded);

/** What the engine makes of the transport's problem: a deadline, a newer app, or a lost link. */
function readProblem(problem: Problem): ChannelProblem {
  if (problem === "timeout" || problem === "newer-version") return problem;

  return "closed";
}

/**
 * A channel on a stream: each message the codec's bytes in a frame.
 *
 * @param handles - The stream and its connection, which closing the channel lets go of.
 */
function createChannel(
  transport: Calls,
  stream: Parameters<Calls["sendFrame"]>[0],
  handles: readonly Handle[],
): Channel {
  return {
    async send(message, timeout) {
      const bytes = await transport.encodeMessage(JSON.stringify(message));
      if (typeof bytes === "string") {
        // The app wrote the message, so a codec that refuses it is a mistake on one side.
        console.error("[sync] the codec refused a message", bytes, message.type);
        return "closed";
      }

      const sent = await transport.sendFrame(stream, bytes, timeout);
      return sent === "sent" ? sent : readProblem(sent);
    },
    async receive(timeout) {
      const bytes = await transport.receiveFrame(stream, MESSAGE_LIMIT, timeout);
      if (bytes === null) return "closed";

      if (typeof bytes === "string") return readProblem(bytes);

      const decoded = await transport.decodeMessage(bytes);
      if (isProblem(decoded)) return decoded === "newer-version" ? decoded : "closed";

      // The codec only gives back JSON that it wrote itself.
      const message: unknown = JSON.parse(decoded);
      return { message };
    },
    async close() {
      // oxlint-disable-next-line no-await-in-loop -- the stream is let go of before its connection.
      for (const handle of handles) await handle[Symbol.asyncDispose]();
    },
  };
}

/**
 * Waits for the other side to open its stream on a connection it opened, and makes a channel of
 * it, or lets go of the connection.
 */
async function acceptChannel(
  transport: Calls,
  incoming: Awaited<ReturnType<Calls["accept"]>>,
  timeout: number,
): Promise<Result<{ peer: DeviceKey; channel: Channel }, ChannelProblem>> {
  if (incoming === "closed" || incoming === "unavailable") return "closed";

  if (typeof incoming === "string") return readProblem(incoming);

  const peer = parseDeviceKey(incoming.nodeId);
  const stream = peer === undefined ? "invalid" : await transport.acceptStream(incoming, timeout);
  if (peer === undefined || typeof stream === "string") {
    await incoming[Symbol.asyncDispose]();
    // Only this connection failed: the engine goes on answering others.
    return "timeout";
  }

  return { peer, channel: createChannel(transport, stream, [stream, incoming]) };
}

/** The engine's link on a started transport, whose node accepts `PROTOCOL`. */
export function create(transport: Calls): Link {
  return {
    async connect(peer, timeout) {
      const connection = await transport.connect(peer, PROTOCOL, timeout);
      if (typeof connection === "string") return readProblem(connection);

      const stream = await transport.open(connection, timeout);
      if (typeof stream === "string") {
        await connection[Symbol.asyncDispose]();
        return readProblem(stream);
      }

      return createChannel(transport, stream, [stream, connection]);
    },
    async accept(timeout) {
      return acceptChannel(transport, await transport.accept(timeout), timeout);
    },
  };
}
