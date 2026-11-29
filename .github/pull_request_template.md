<!--
What this changes and why, in a few sentences: what a reviewer needs to know before the diff. Link
the issue it's for. Decisions a reviewer should weigh go here too, each with its reason.
-->

## Review order

<!--
Two ways through the diff, each a short numbered list of files or folders with a few words on what
to look at. A small change may need only one of them, or a single line. Written by hand until a
review tool can give the order itself (SantaClaas/week-budget-planner#155).
-->

**Bottom-up**, from the pieces to what they make, the way a file reads (see "Declare before use" in
`docs/guidelines/principles.md`): types and pure functions first, then the code that puts them
together, then the edges: storage, workers, the page.

1.

**Top-down**, from what the consumer gets to how it's done (see "The consumer's needs come first" in
`docs/guidelines/principles.md`): the spec, the screen or the interface first, then what implements
it.

1.

## Checks

<!-- What ran and passed, and what didn't run, with why. -->
