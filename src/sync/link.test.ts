import { describe, expect, it } from "vitest";

import { parseDeviceKey } from "../device/index.ts";
import { requireValue } from "../merge/test-data.ts";
import type { Transport } from "../transport/index.ts";
import type { Channel, Link } from "./engine.ts";
import { PROTOCOL, create } from "./link.ts";
import type { Message } from "./message.ts";
import { NO_CHANGE } from "./origin.ts";

const PEER = requireValue(parseDeviceKey("a".repeat(64)), "device key");

/** The channel the link connected, or a throw. */
async function connectChannel(link: Link): Promise<Channel> {
  const channel = await link.connect(PEER, 1000);
  if (typeof channel === "string") throw new TypeError(`Not connected: ${channel}.`);

  return channel;
}

/** The channel the link accepted, or a throw. */
async function acceptChannel(link: Link): Promise<Awaited<ReturnType<Link["accept"]>> & object> {
  const accepted = await link.accept(1000);
  if (typeof accepted === "string") throw new TypeError(`Not accepted: ${accepted}.`);

  return accepted;
}

/** A transport whose codec is plain UTF-8 text, recording what it was asked to do. */
function createFakeTransport(received: (Uint8Array | null | "timeout")[], decoded?: string) {
  const calls: string[] = [];
  const sent: string[] = [];
  const createHandle = (what: string) => ({
    [Symbol.asyncDispose]: () => {
      calls.push(`dispose ${what}`);
      return Promise.resolve();
    },
  });
  const transport: Parameters<typeof create>[0] = {
    connect: (nodeId, protocol) => {
      calls.push(`connect ${nodeId.slice(0, 1)} ${protocol}`);
      return Promise.resolve({ connection: 1, ...createHandle("connection") });
    },
    accept: () => Promise.resolve({ connection: 2, nodeId: PEER, ...createHandle("incoming") }),
    open: () => Promise.resolve({ stream: 1, ...createHandle("stream") }),
    acceptStream: () => Promise.resolve({ stream: 2, ...createHandle("stream") }),
    sendFrame: (_stream, bytes) => {
      sent.push(new TextDecoder().decode(bytes));
      return Promise.resolve("sent");
    },
    receiveFrame: () => Promise.resolve(received.shift() ?? null),
    encodeMessage: (message) => Promise.resolve(new TextEncoder().encode(message)),
    decodeMessage: (bytes) => Promise.resolve(decoded ?? new TextDecoder().decode(bytes)),
  } satisfies Partial<Transport>;
  return { transport, calls, sent };
}

const HAVE: Message = { type: "have", received: NO_CHANGE };

describe("the sync engine's link on the transport", () => {
  it("connects for the sync protocol and sends each message encoded in a frame", async () => {
    const { transport, calls, sent } = createFakeTransport([]);
    const channel = await connectChannel(create(transport));

    expect(await channel.send(HAVE, 1000)).toBe("sent");
    expect(calls).toEqual([`connect a ${PROTOCOL}`]);
    expect(sent).toEqual([JSON.stringify(HAVE)]);

    await channel.close();
    expect(calls).toEqual([`connect a ${PROTOCOL}`, "dispose stream", "dispose connection"]);
  });

  it("reads each frame as a message, and the end of the stream as closed", async () => {
    const frame = new TextEncoder().encode(JSON.stringify(HAVE));
    const { transport } = createFakeTransport([frame, "timeout", null]);
    const accepted = await acceptChannel(create(transport));

    expect(accepted.peer).toBe(PEER);
    expect(await accepted.channel.receive(1000)).toEqual({ message: HAVE });
    expect(await accepted.channel.receive(1000)).toBe("timeout");
    expect(await accepted.channel.receive(1000)).toBe("closed");
  });

  it("names a message from a newer app apart from one that isn't a message", async () => {
    const frame = new Uint8Array([0, 2]);
    const newer = createFakeTransport([frame], "newer-version").transport;
    const invalid = createFakeTransport([frame], "invalid").transport;

    const fromNewer = await acceptChannel(create(newer));
    const fromInvalid = await acceptChannel(create(invalid));

    expect(await fromNewer.channel.receive(1000)).toBe("newer-version");
    expect(await fromInvalid.channel.receive(1000)).toBe("closed");
  });

  it("lets go of a connection from a key that isn't a device's, and goes on answering", async () => {
    const { transport, calls } = createFakeTransport([]);
    const link = create({
      ...transport,
      accept: () =>
        Promise.resolve({
          connection: 3,
          nodeId: "not a key",
          [Symbol.asyncDispose]: () => {
            calls.push("dispose incoming");
            return Promise.resolve();
          },
        }),
    });

    expect(await link.accept(1000)).toBe("timeout");
    expect(calls).toEqual(["dispose incoming"]);
  });
});
