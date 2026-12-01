/**
 * The code a device that's in shows, and a new device reads, to join (see Adding a device in
 * docs/spec/self-service.md): the device's key, a secret of 128 random bits that works once, and
 * the relay it's reached through when that isn't the app's own. As text it's base32 (RFC 4648,
 * capital letters and the digits 2 to 7, no padding), which a QR code holds in its compact
 * alphanumeric mode and a person can copy without mistaking one character for another.
 *
 * Its bytes: the code's version (1), the key's 32 bytes, the secret's 16, and the relay's URL as
 * UTF-8 to the end, or nothing for the app's own relay. Without a relay it's 79 characters.
 */
import { parseDeviceKey, parseRelay, type DeviceKey, type Relay } from "../../device/index.ts";
import type { Result } from "../../result.ts";

const VERSION = 1;
const KEY_LENGTH = 32;
const SECRET_LENGTH = 16;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** A new code's secret: 128 random bits. */
export const createSecret = (): Uint8Array<ArrayBuffer> =>
  crypto.getRandomValues(new Uint8Array(SECRET_LENGTH));

/** What a code holds. The relay is undefined for the app's own. */
export type Invitation = {
  readonly key: DeviceKey;
  readonly secret: Uint8Array<ArrayBuffer>;
  readonly relay: Relay | undefined;
};

const encodeHexadecimal = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const decodeHexadecimal = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(text.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16));

/** Bytes as base32: five bits a character, the last one filled up with zero bits. */
function encodeBase32(bytes: Uint8Array): string {
  let text = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += ALPHABET[(buffer >> bits) & 0b1_1111];
    }

    buffer &= (1 << bits) - 1;
  }

  return bits > 0 ? text + ALPHABET[(buffer << (5 - bits)) & 0b1_1111] : text;
}

/** Base32's bytes, or undefined for a character that isn't one of its 32. */
function decodeBase32(text: string): Uint8Array<ArrayBuffer> | undefined {
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const character of text) {
    const value = ALPHABET.indexOf(character);
    if (value === -1) return undefined;

    buffer = (buffer << 5) | value;
    bits += 5;
    if (bits < 8) continue;

    bits -= 8;
    bytes.push((buffer >> bits) & 0xff);
    buffer &= (1 << bits) - 1;
  }

  // Canonical only: no whole character left over, and the bits that fill up the last one are zero,
  // so one code is written only one way.
  if (bits >= 5 || buffer !== 0) return undefined;

  return Uint8Array.from(bytes);
}

/** The code for an invitation, as the text a QR code and the copy button carry. */
export function write(invitation: Invitation): string {
  if (invitation.secret.length !== SECRET_LENGTH) {
    throw new RangeError(`A code's secret is ${String(SECRET_LENGTH)} bytes.`);
  }

  const relay = new TextEncoder().encode(invitation.relay ?? "");
  const bytes = new Uint8Array(1 + KEY_LENGTH + SECRET_LENGTH + relay.length);
  bytes.set([VERSION], 0);
  bytes.set(decodeHexadecimal(invitation.key), 1);
  bytes.set(invitation.secret, 1 + KEY_LENGTH);
  bytes.set(relay, 1 + KEY_LENGTH + SECRET_LENGTH);
  return encodeBase32(bytes);
}

/**
 * Reads a code as it was scanned or pasted. Spaces and line breaks a paste may bring are left out,
 * and small letters read as capitals.
 *
 * @returns What it holds, "newer-version" for a code from a newer app, or "invalid-code" for text
 *   that isn't a code.
 */
export function read(text: string): Result<Invitation, "invalid-code" | "newer-version"> {
  const bytes = decodeBase32(text.replaceAll(/\s/gu, "").toUpperCase());
  if (bytes === undefined || bytes.length < 1 + KEY_LENGTH + SECRET_LENGTH) return "invalid-code";

  const [version] = bytes;
  if (version !== VERSION) return (version ?? 0) > VERSION ? "newer-version" : "invalid-code";

  const key = parseDeviceKey(encodeHexadecimal(bytes.subarray(1, 1 + KEY_LENGTH)));
  const secret = bytes.slice(1 + KEY_LENGTH, 1 + KEY_LENGTH + SECRET_LENGTH);
  const relayBytes = bytes.subarray(1 + KEY_LENGTH + SECRET_LENGTH);
  if (key === undefined) return "invalid-code";

  if (relayBytes.length === 0) return { key, secret, relay: undefined };

  let relayText: string;
  try {
    relayText = new TextDecoder("utf-8", { fatal: true }).decode(relayBytes);
  } catch {
    return "invalid-code";
  }

  const relay = parseRelay(relayText);
  return relay === undefined ? "invalid-code" : { key, secret, relay };
}
