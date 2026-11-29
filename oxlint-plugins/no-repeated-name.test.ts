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

new RuleTester().run("no-repeated-name", rule, {
  valid: [
    // Read from a variable with another name, or the platform's own longer names.
    "send(handle.stream);",
    "const root = document.documentElement;",
    "if (Array.isArray(rows)) count(rows);",
    "const above = node.parent.parent;",
    // A computed key is no name.
    "const value = budget[budget];",
  ],
  invalid: [
    { code: "send(stream.stream);", errors: 1 },
    { code: "const above = parent.parent;", errors: 1 },
    { code: "if (key.key === 'Escape') stop();", errors: 1 },
  ],
});
