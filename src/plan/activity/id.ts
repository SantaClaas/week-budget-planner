// An activity's id (see docs/spec/data-model.md), in the format every id has (see ../id.ts).
import type { Brand } from "../../brand.ts";
import * as id from "../id.ts";

export type ActivityId = Brand<string, "ActivityId">;

/**
 * Gives a checked or newly made id its brand. Only the functions below call it, so this is the one
 * type assertion in the module.
 */
// oxlint-disable-next-line typescript/consistent-type-assertions -- the one place an id becomes a brand (see Branded types in docs/guidelines/typescript.md).
const brand = (value: string): ActivityId => value as ActivityId;

/** A new random id. */
export const create = (): ActivityId => brand(id.create());

/** The id as it is, or undefined when it isn't a valid id, so the caller gives it a new one. */
export const sanitize = (value: string): ActivityId | undefined =>
  id.isValid(value) ? brand(value) : undefined;
