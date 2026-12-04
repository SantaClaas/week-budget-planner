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
import type { Brand } from "../../brand.ts";
import type { DeviceKey } from "../../device/index.ts";

const PROOF_LABEL = new TextEncoder().encode("week-budget-planner join 1");
const COMPARISON_LABEL = new TextEncoder().encode("week-budget-planner compare 1");

/** A proof that a new device read the code: an HMAC-SHA256 as 64 lowercase hexadecimal digits. */
export type Proof = Brand<string, "Proof">;

const PROOF = /^[0-9a-f]{64}$/u;

/**
 * Gives a checked proof its brand. Only {@link parseProof} and {@link sign} call it, with text that
 * is 64 lowercase hexadecimal digits, so this is the one type assertion in the module.
 */
function brand(value: string): Proof {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- the one place a checked proof becomes a brand (see Branded types in docs/guidelines/typescript.md).
  return value as Proof;
}

/** Parses a received proof strictly: 64 lowercase hexadecimal digits, nothing else. */
export const parseProof = (value: unknown): Proof | undefined =>
  typeof value === "string" && PROOF.test(value) ? brand(value) : undefined;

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

/** The proof a new device sends. */
export async function sign(secret: Uint8Array<ArrayBuffer>, keys: Keys): Promise<Proof> {
  const signature = await crypto.subtle.sign(
    "HMAC",
    await importSecret(secret),
    writeInput(PROOF_LABEL, keys),
  );
  return brand(encodeHexadecimal(new Uint8Array(signature)));
}

/** Whether a received proof is the one the code's secret makes for these two keys. */
export async function verify(
  secret: Uint8Array<ArrayBuffer>,
  keys: Keys,
  proof: Proof,
): Promise<boolean> {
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
