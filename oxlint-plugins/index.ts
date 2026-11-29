import { definePlugin } from "@oxlint/plugins";

import blankLineAfterScope from "./blank-line-after-scope.ts";
import functionStartsWithVerb from "./function-starts-with-verb.ts";
import noElse from "./no-else.ts";
import noIntermediateArray from "./no-intermediate-array.ts";
import noKind from "./no-kind.ts";
import noRepeatedName from "./no-repeated-name.ts";
import noSharedNoun from "./no-shared-noun.ts";
import noSharedPrefix from "./no-shared-prefix.ts";
import oneOperationPerTry from "./one-operation-per-try.ts";
import preferUsing from "./prefer-using.ts";
import shorterBranchFirst from "./shorter-branch-first.ts";
import requireReason from "./require-reason.ts";

/** The project's own lint rules, named `week-budget-planner/<rule>` in .oxlintrc.json. */
export default definePlugin({
  meta: { name: "week-budget-planner" },
  rules: {
    "blank-line-after-scope": blankLineAfterScope,
    "function-starts-with-verb": functionStartsWithVerb,
    "no-else": noElse,
    "no-intermediate-array": noIntermediateArray,
    "no-kind": noKind,
    "no-repeated-name": noRepeatedName,
    "no-shared-noun": noSharedNoun,
    "no-shared-prefix": noSharedPrefix,
    "one-operation-per-try": oneOperationPerTry,
    "prefer-using": preferUsing,
    "shorter-branch-first": shorterBranchFirst,
    "require-reason": requireReason,
  },
});
