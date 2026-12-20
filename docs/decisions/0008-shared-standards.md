# 0008 Shared rules and tools, from `@claas.dev` packages

**Status:** Accepted, 2026-12-20.

## Context

The lint rules, guidelines, checks and settings that started in this project were copied into [SantaClaas/ebe](https://github.com/SantaClaas/ebe) and [SantaClaas/bunny-and-slyde](https://github.com/SantaClaas/bunny-and-slyde), and the copies had drifted apart: the same oxlint rules under three plugin names, checks that differed by dozens of lines, and guidelines that stated the same rules with each project's own examples. The project's author wants to improve them in one place and have every project pick up the change (the project's author, 2026-12-19).

## Decision

This project takes its shared rules and tools from [SantaClaas/claas.dev](https://github.com/SantaClaas/claas.dev), the author's monorepo, and adopts the decisions recorded there. The reasons and the alternatives are kept in those records, not repeated here:

- [0001 One repository](https://github.com/SantaClaas/claas.dev/blob/main/docs/decisions/0001-one-repository.md): the shared pieces live in claas.dev.
- [0004 npm packages](https://github.com/SantaClaas/claas.dev/blob/main/docs/decisions/0004-npm-packages.md): `@claas.dev/configuration` (which brings `@claas.dev/oxlint-plugin`), `@claas.dev/guidelines` and the reusable workflows, and the room each project has to adapt them.
- [0005 Changesets](https://github.com/SantaClaas/claas.dev/blob/main/docs/decisions/0005-changesets.md) and [0008 Staged releases](https://github.com/SantaClaas/claas.dev/blob/main/docs/decisions/0008-releases.md): how a version is released.
- [0006 Guidelines for agents](https://github.com/SantaClaas/claas.dev/blob/main/docs/decisions/0006-guidelines-for-agents.md): `sync` copies the guidelines in, and this project's own part goes in `docs/guidelines/<topic>.in-this-project.md`.
- [0007 The tools in Rust](https://github.com/SantaClaas/claas.dev/blob/main/docs/decisions/0007-tools-in-rust.md): `claas-dev-lint` checks the Rust and the shared Cargo settings.

What only this project needs stays here: the shapes, colors, transport and Content Security Policy builds, the iconset build, the checks for links, the glossary, dependencies, crate age and the module graph until they're shared, the metrics, and the server's runner.

## Alternatives

- **Keep copying.** Dropped: the copies drift, and an improvement has to be made in every project.

## Consequences

- **The settings here only add what's particular to this project.** [`oxlint.config.ts`](../../oxlint.config.ts) and [`oxfmt.config.ts`](../../oxfmt.config.ts) build on `@claas.dev/configuration`, and the lint rules are named `claas.dev/<rule>`, in disable comments too.
- **The shared guidelines are copies**, which `pnpm guidelines` writes and `pnpm guidelines:check` keeps in step, so they're edited in claas.dev or in this project's `*.in-this-project.md` files, never in the copy.
- **`@claas.dev/*` is exempt from the week's wait** in [`pnpm-workspace.yaml`](../../pnpm-workspace.yaml), with its reason there, so an update lands the day it's released.
- **An update is a pull request here:** a new package version, or a new commit for the shared workflows and `claas-dev-lint`.
