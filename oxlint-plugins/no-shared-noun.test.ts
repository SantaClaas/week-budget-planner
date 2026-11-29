import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import rule from "./no-shared-noun.ts";

// RuleTester names and runs its own tests, and makes the assertions in them. Handing it Vitest's
// describe and it lets Vitest report them.
RuleTester.describe = (text, run) => {
  // oxlint-disable-next-line vitest/valid-title, vitest/valid-describe-callback -- RuleTester passes its own title and callback through.
  describe(text, run);
};
RuleTester.it = (text, run) => {
  // oxlint-disable-next-line vitest/valid-title, vitest/expect-expect -- RuleTester passes its own title through and asserts inside run.
  it(text, run);
};

const filename = "src/plan/stamp.ts";

new RuleTester().run("no-shared-noun", rule, {
  valid: [
    // Two aren't three yet.
    { code: "export const parseTime = () => 0; export const sanitizeTime = () => 0;", filename },
    // The verb groups nothing.
    {
      code: "export function createActivityId() {} export function createBlockId() {} export function createNode() {}",
      filename,
    },
    // What a module keeps to itself isn't counted.
    {
      code: "const parseTime = () => 0; const sanitizeTime = () => 0; function incrementTime() {} export { parseTime };",
      filename,
    },
    // A name that doesn't start with a verb has no noun to count.
    {
      code: "export const timeOf = () => 0; export const timeAt = () => 0; export const timeIn = () => 0;",
      filename,
    },
    // Words that join a verb to what follows aren't nouns.
    {
      code: "type Tab = { closeForReload(): void; closeForUpdate(): void; waitForAbort(): void };",
      filename,
    },
    // Values that aren't functions.
    { code: "export const parseTime = 1, sanitizeTime = 2, incrementTime = 3;", filename },
  ],
  invalid: [
    {
      code: "export const sanitizeTime = () => 0; export const parseTime = () => 0; export function incrementTime() {}",
      filename,
      errors: [
        {
          message:
            'sanitizeTime, parseTime, incrementTime share the noun "Time": give it a module of its own, named "time", whose functions drop it.',
        },
      ],
    },
    // The first word after the verb is the noun.
    {
      code: "export function formatClock() {} export function formatClockRange() {} export function formatClockDatetime() {}",
      filename,
      errors: 1,
    },
    // In a module of that noun, the functions drop it.
    {
      code: "export function parseStamp() {} export function readStamp() {} export function compareStamp() {}",
      filename,
      errors: [
        {
          message:
            'parseStamp, readStamp, compareStamp repeat "Stamp", which the module stamp already says: drop it from their names.',
        },
      ],
    },
    // An index is named for its folder.
    {
      code: "export function parseDayIndex() {} export function wrapDayIndex() {} export function sanitizeDayMinute() {}",
      filename: "src/plan/day/index.ts",
      errors: [
        {
          message:
            'parseDayIndex, wrapDayIndex, sanitizeDayMinute repeat "Day", which the module day already says: drop it from their names.',
        },
      ],
    },
    // Methods of a type, of an interface and of a class.
    {
      code: "type Storage = { getItem(): void; setItem: () => void; removeItem(): void };",
      filename,
      errors: 1,
    },
    {
      code: "interface Storage { getItem(): void; setItem(): void; removeItem(): void }",
      filename,
      errors: 1,
    },
    {
      code: "class Storage { getItem() {} setItem = () => {}; removeItem() {} }",
      filename,
      errors: 1,
    },
  ],
});
