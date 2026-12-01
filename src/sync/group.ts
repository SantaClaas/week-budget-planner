// A sync group's identifier (see The messages in docs/spec/self-service.md and The envelope in
// docs/spec/sync.md), and the group this device syncs in, kept in the device's vault. The parser is
// strict: it gives back undefined for anything the app couldn't have made.
import type { Brand } from "../brand.ts";
import { parseDeviceKey, type DeviceKey } from "../device/index.ts";
import * as vault from "../device/vault.ts";

/**
 * A group's id: 128 random bits written as 32 lowercase hexadecimal digits, matching `DeviceKey`'s
 * hexadecimal form.
 */
export type GroupId = Brand<string, "GroupId">;

const GROUP_ID = /^[0-9a-f]{32}$/u;

/**
 * Gives a checked group id its brand. Only {@link parseGroupId} and {@link create} call it, with
 * text that is 32 lowercase hexadecimal digits, so this is the one type assertion in the module.
 */
function brand(value: string): GroupId {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- the one place a checked group id becomes a brand (see Branded types in docs/guidelines/typescript.md).
  return value as GroupId;
}

/** Parses a group id strictly: 32 lowercase hexadecimal digits, nothing else. */
export const parseGroupId = (value: unknown): GroupId | undefined =>
  typeof value === "string" && GROUP_ID.test(value) ? brand(value) : undefined;

/** The vault's record of the group this device syncs in. */
const GROUP_RECORD = "group";
/** The vault's record of the device this one joined the group through. */
const SPONSOR_RECORD = "sponsor";

/** A new group's id: 128 random bits, for a device that turns syncing on alone. */
export function create(): GroupId {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return brand(Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(""));
}

/**
 * The group this device syncs in, kept in the device's vault: undefined when syncing was never
 * turned on here, or the vault was emptied. A record that isn't a group's id counts as none.
 */
export async function load(): Promise<GroupId | undefined | "unavailable"> {
  const opened = await vault.open();
  if (opened === "unavailable") return opened;

  using database = opened;
  const [groupId] = await database.read(vault.STORE_NAME, [GROUP_RECORD]);
  return parseGroupId(groupId);
}

/**
 * Keeps the group this device syncs in from now on, and the device it joined through, if it
 * joined: until the list that device sends arrives, it's the only one this device knows is in the
 * group, also after a reload.
 */
export async function keep(groupId: GroupId, sponsor?: DeviceKey): Promise<"kept" | "unavailable"> {
  const opened = await vault.open();
  if (opened === "unavailable") return opened;

  using database = opened;
  using writing = database.startWriting(vault.STORE_NAME);
  await writing.store.put(GROUP_RECORD, groupId);
  if (sponsor !== undefined) await writing.store.put(SPONSOR_RECORD, sponsor);

  await writing.commit();
  return "kept";
}

/** The device this one joined the group through, or undefined for one that turned syncing on. */
export async function loadSponsor(): Promise<DeviceKey | undefined | "unavailable"> {
  const opened = await vault.open();
  if (opened === "unavailable") return opened;

  using database = opened;
  const [sponsor] = await database.read(vault.STORE_NAME, [SPONSOR_RECORD]);
  return parseDeviceKey(sponsor);
}
