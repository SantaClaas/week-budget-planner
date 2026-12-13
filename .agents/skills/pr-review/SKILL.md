---
name: pr-review
description: Review pull requests in week-budget-planner against the repository specification, coding guidelines, glossary, security model, and test expectations.
---

# Pull request review

Review pull requests thoroughly, focusing on real defects, spec drift, security gaps, missing tests, and semantic guideline violations.

## Before writing comments

1. Read `AGENTS.md`, `docs/SPEC.md`, and `docs/CODING-GUIDELINES.md`.
2. Read the topic files in `docs/spec/` and `docs/guidelines/` that match the files changed in the pull request (for example: `docs/guidelines/typescript.md`, `docs/guidelines/solid.md`, `docs/guidelines/css.md`, `docs/guidelines/database.md`, `docs/guidelines/tests.md`, `docs/guidelines/rust.md`, `docs/guidelines/workflows.md`, `docs/spec/persistence.md`, `docs/spec/security.md`, `docs/spec/threat-model.md`, `docs/spec/accessibility.md`, `docs/spec/network.md`, `docs/spec/sync.md`, `docs/spec/glossary.md`).
3. Read the full surrounding files changed by the pull request, not only the diff hunks, so invariants, callers, and error paths are clear.
4. Check existing review comments on the pull request and avoid repeating findings that are already open and unchanged.

## What to check

- **Correctness and edge cases:** logic errors, off-by-one boundaries (including overnight blocks and week wrap-around), race conditions, stuck state guards, leaked resources, swallowed errors, and unhandled failure paths.
- **Spec and glossary fidelity:** behavior matches `docs/spec/`, UI copy and identifiers use the terms in `docs/spec/glossary.md` (never its "Wrong names" column), and Material 3 values come from Google's sources only.
- **Security and privacy:** no HTML from strings (`innerHTML`), Trusted Types and Content Security Policy intact, browser permissions explained before prompting, import validation strict, workflows least-privilege with hash-pinned actions and no template injection.
- **Coding guidelines:** consumer's needs first, pure core with side effects at edges, no abbreviations, declare before use, return early instead of `else`, one operation per `try`, strict types with justified exceptions and matching tests, Solid 2.0 APIs (not 1.x).
- **Tests:** new behavior, edge cases, and type/lint exceptions have tests; paths that could lose the user's plan have browser tests.
- **Documentation sync:** changes that add dependencies, modules, loaded assets, workflows, or security boundaries update `docs/DEPENDENCIES.md`, `docs/MODULES.md`, `docs/LOADING.md`, or `docs/spec/threat-model.md` as required.

## How to write findings

- Anchor each finding to the exact repository-relative `path` and 1-based right-side `line` number in the diff hunk.
- Explain clearly what is wrong, why it matters, and a concrete fix.
- Skip formatting or lint trivia already enforced by CI (`oxfmt`, `oxlint`, `cargo fmt`, `cargo clippy`, `actionlint`, `zizmor`, `typos`) unless a semantic rule or safety issue is missed.
- If the pull request looks solid and has no findings, return an empty `comments` list and a brief summary confirming what was checked.
