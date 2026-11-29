import { describe, expect, it } from "vitest";

import { HANDLER_PREPOSITION, PREPOSITIONS } from "./words.ts";
import words from "./words.json" with { type: "json" };

const lists = Object.entries(words);

describe("the word lists", () => {
  it.each(lists)("hold lowercase words only: %s", (_, list) => {
    expect(list.filter((word) => !/^[a-z]+$/u.test(word))).toEqual([]);
  });

  it.each(lists)("are sorted, with each word once: %s", (_, list) => {
    expect(list).toEqual([...new Set(list)].toSorted());
  });

  it("hold each word in one list only", () => {
    const all = lists.flatMap(([, list]) => list);
    expect(all).toHaveLength(new Set(all).size);
  });

  it("know the handlers' preposition", () => {
    expect(PREPOSITIONS.has(HANDLER_PREPOSITION)).toBe(true);
  });
});
