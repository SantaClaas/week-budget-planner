import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import rule from "./no-shared-prefix.ts";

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

const filename = "activity.ts";

new RuleTester().run("no-shared-prefix", rule, {
  valid: [
    {
      code: "type Activity = { name: string; budget: { minutes: number; createdAt: string } };",
      filename,
    },
    // One property that starts with a word is no group.
    { code: "type Activity = { budgetMinutes: number; days: number };", filename },
    // Functions start with verbs, which make no group.
    { code: "type Ids = { createActivityId(): string; createBlockId(): string };", filename },
    {
      code: "type Ids = { createActivityId: () => string; createBlockId: () => string };",
      filename,
    },
    { code: "class Ids { createActivityId() { return ''; } createBlockId = () => ''; }", filename },
    // Booleans and event handlers.
    { code: "type Form = { isOpen: boolean; isValid: boolean };", filename },
    {
      code: "type Properties = { onMove: () => void; onEnd: () => void; onDone?: Handler };",
      filename,
    },
    {
      code: "type Flags = { hasName: boolean; hasHue: boolean; canSave: boolean; canUndo: boolean };",
      filename,
    },
    // An optional function, written as a union for exactOptionalPropertyTypes.
    {
      code: "type Handlers = { createA: (() => void) | undefined; createB?: (() => void) | null };",
      filename,
    },
    // A getter and its setter are one property.
    { code: "class Plan { get dayHours() { return 0; } set dayHours(value) {} }", filename },
    // A key written as a string belongs to a format at the edge.
    { code: 'type Exception = { "approved-by": string; "approved-on": string };', filename },
    // A computed key is no name.
    { code: "type Row = { [dayKey]: number; [dayOther]: number };", filename },
    // Separate types aren't one group.
    { code: "type First = { dayStart: number }; type Second = { dayEnd: number };", filename },
  ],
  invalid: [
    {
      code: "type Activity = { budgetMinutes: number; budgetCreatedAt: string };",
      filename,
      errors: 1,
    },
    { code: "interface Settings { dayStart: number; dayEnd: number }", filename, errors: 1 },
    { code: "class Origin { changedAt = 0; changedBy = null; }", filename, errors: 1 },
    // The word alone and a longer name.
    { code: "type Row = { placed: string; placedMinutes: number };", filename, errors: 1 },
    // Numbered siblings, split at the digit as function-starts-with-verb splits a name.
    { code: "type Cubic = { control0: Point; control1: Point };", filename, errors: 1 },
    // A class's getters are properties.
    {
      code: "class Plan { get dayStart() { return 7; } get dayEnd() { return 22; } }",
      filename,
      errors: 1,
    },
    // A type written inline, in a parameter.
    {
      code: "function read(record: { changedAt: number; changedBy: string }) {}",
      filename,
      errors: 1,
    },
    // Each group once.
    {
      code: "type Point = { startX: number; startY: number; endX: number; endY: number; endZ: number };",
      filename,
      errors: [
        {
          message:
            'startX, startY all start with "start": group them under one property named "start", or name each for what it is.',
        },
        {
          message:
            'endX, endY, endZ all start with "end": group them under one property named "end", or name each for what it is.',
        },
      ],
    },
  ],
});
