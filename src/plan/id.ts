// The format every id has, an activity's or a block's (see docs/spec/data-model.md). Each id's own
// type and brand are with what it names: src/plan/activity/id.ts and src/plan/block/id.ts.
import { customAlphabet } from "nanoid";

/**
 * nanoid-dictionary's `nolookalikesSafe`: no characters that look alike and no vowels, so ids read
 * back easily from a URL and never spell words (see docs/spec/data-model.md).
 */
const ID_ALPHABET = "6789BCDFGHJKLMNPQRTWbcdfghjkmnpqrtwz";

/** A new random id of 12 characters. */
export const create: () => string = customAlphabet(ID_ALPHABET, 12);

/**
 * Ids from storage, an import or the example week are kept when they are 1 to 40 characters, counted
 * as code points, the way the database's `length()` counts them and every implementation of the
 * protocol can (see docs/spec/data-model.md).
 */
export function isValid(value: string): boolean {
  const characters = Iterator.from(value).reduce((count) => count + 1, 0);
  return characters >= 1 && characters <= 40;
}
