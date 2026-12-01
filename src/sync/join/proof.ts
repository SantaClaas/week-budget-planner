/**
 * What joining proves, with the Web Crypto API (see Adding a device in docs/spec/self-service.md):
 *
 * - **The proof** that a new device read the code: HMAC-SHA256, keyed with the code's secret, over
 *   the label "week-budget-planner join 1" in UTF-8, the inviting device's key and the new device's
 *   key, 32 bytes each. The keys make it good for this one connection only, and the secret never
 *   travels. It's checked with `crypto.subtle.verify`, which takes as long whichever byte differs.
 * - **The comparison digits** both devices show, so the person can check that the device asking is
 *   the one in their hand: the first 4 bytes of SHA-256 over the label
 *   "week-budget-planner compare 1" and the same two keys, as a whole number big-endian, modulo a
 *   million, as six digits. A device that connected with the code from somewhere else has another
 *   key, and so other digits, and it can't know which the person's device shows.
 *
 * Each label names its purpose and its version, so neither value can stand in for the other or
 * for anything else made from the same secret or keys. The test vectors were computed with
 * Python's `hmac` and `hashlib`, apart from this code.
 */
import type { DeviceKey } from "../../device/index.ts";

const PROOF_LABEL = new TextEncoder().encode("week-budget-planner join 1");
const COMPARISON_LABEL = new TextEncoder().encode("week-budget-planner compare 1");

/** The two devices joining: the one that's in, and the new one. */
type Keys = { readonly inviting: DeviceKey; readonly joining: DeviceKey };

const decodeHexadecimal = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(text.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16));

const encodeHexadecimal = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** The label, then both keys' bytes. */
function writeInput(label: Uint8Array, keys: Keys): Uint8Array<ArrayBuffer> {
  const inviting = decodeHexadecimal(keys.inviting);
  const joining = decodeHexadecimal(keys.joining);
  const input = new Uint8Array(label.length + inviting.length + joining.length);
  input.set(label, 0);
  input.set(inviting, label.length);
  input.set(joining, label.length + inviting.length);
  return input;
}

const importSecret = (secret: Uint8Array<ArrayBuffer>): Promise<CryptoKey> =>
  crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);

/** The proof a new device sends, as 64 lowercase hexadecimal digits. */
export async function sign(secret: Uint8Array<ArrayBuffer>, keys: Keys): Promise<string> {
  const signature = await crypto.subtle.sign(
    "HMAC",
    await importSecret(secret),
    writeInput(PROOF_LABEL, keys),
  );
  return encodeHexadecimal(new Uint8Array(signature));
}

/** A proof as `sign` writes it: 64 lowercase hexadecimal digits, 32 bytes. */
const PROOF = /^[0-9a-f]{64}$/u;

/**
 * Whether a received proof is the one the code's secret makes for these two keys. Anything but 64
 * lowercase hexadecimal digits isn't, here as where the message is read.
 */
export async function verify(
  secret: Uint8Array<ArrayBuffer>,
  keys: Keys,
  proof: string,
): Promise<boolean> {
  if (!PROOF.test(proof)) return false;

  return crypto.subtle.verify(
    "HMAC",
    await importSecret(secret),
    decodeHexadecimal(proof),
    writeInput(PROOF_LABEL, keys),
  );
}

/** The six digits both devices show, as "482 913". */
export async function compare(keys: Keys): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", writeInput(COMPARISON_LABEL, keys));
  const number = new DataView(hash).getUint32(0) % 1_000_000;
  const digits = number.toString().padStart(6, "0");
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}
