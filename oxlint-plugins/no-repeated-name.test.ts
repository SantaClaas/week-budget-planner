import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import rule from "./no-repeated-name.ts";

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

const filename = "budget.ts";

new RuleTester().run("no-repeated-name", rule, {
  valid: [
    { code: "type Budget = { mode: string; minutes: number; days: number };", filename },
    // The type's name as part of a longer word isn't the type's name.
    { code: "type Budget = { budgeted: boolean };", filename },
    // An activity's budget minutes say whose budget, which the type doesn't.
    { code: "type Activity = { budgetMinutes: number };", filename },
    { code: "interface Node { id: string }", filename },
    { code: "class Block { start = 0; }", filename },
    // A computed key is no name.
    { code: "type Budget = { [budgetKey]: number };", filename },
    // Read from a variable with another name, or the platform's own longer names.
    { code: "send(handle.stream);", filename },
    { code: "const root = document.documentElement;", filename },
    { code: "if (Array.isArray(rows)) count(rows);", filename },
    { code: "const above = node.parent.parent;", filename },
    { code: "const value = budget[budget];", filename },
  ],
  invalid: [
    { code: "type Budget = { budgetMinutes: number };", filename, errors: 1 },
    { code: "type Budget = { budget: number };", filename, errors: 1 },
    { code: "type Budget = { weeklyBudget: number };", filename, errors: 1 },
    { code: "type Budget = { budget2: number };", filename, errors: 1 },
    {
      code: "type Message = { type: 'a'; messageId: string } | { type: 'b'; messageText: string };",
      filename,
      errors: 2,
    },
    { code: "type Row = { id: string } & { rowStamp: string };", filename, errors: 1 },
    { code: "interface Stamp { stampTime: number }", filename, errors: 1 },
    { code: "class Stream { streamId = 0; close() {} }", filename, errors: 1 },
    { code: "const Stream = class Stream { streamId = 0; };", filename, errors: 1 },
    { code: "send(stream.stream);", filename, errors: 1 },
    { code: "const above = parent.parent;", filename, errors: 1 },
    { code: "if (key.key === 'Escape') stop();", filename, errors: 1 },
  ],
});
