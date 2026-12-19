# 0008 Shared rules and tools, published as `@claas.dev` packages

**Status:** Proposed.

## Context

The lint rules, guidelines, checks and settings that started in this project have been copied into [SantaClaas/ebe](https://github.com/SantaClaas/ebe) and [SantaClaas/bunny-and-slyde](https://github.com/SantaClaas/bunny-and-slyde), and more projects will follow. A copy that's improved in one project doesn't reach the others, and the copies have already drifted apart:

- **The oxlint rules** in [`oxlint-plugins/`](../../oxlint-plugins/) run the same code in all three. Only the plugin's name (`week-budget-planner/no-else`, `ebe/no-else`), the examples in the doc comments and a few verbs in `words.json` differ.
- **The checks** have started to drift: `check-must-use.ts` is 36 to 41 lines different between the copies. `check-crate-age.ts` matches except for one line. The checks only this project has so far (links, dependencies, glossary, module graph, metrics) would work in any repository once their paths become options.
- **The guidelines** in [`docs/guidelines/`](../guidelines/) state the same rules everywhere, but each copy took its examples from its own code: the planner's blocks and activities here, GTFS stops and journeys in ebe. Each file differs by up to about 120 lines.
- **The settings** (`.oxlintrc.json`, `.oxfmtrc.json`, `typos.toml`, `pnpm-workspace.yaml`, `deny.toml`) differ by 5 to 65 lines. `clippy.toml` and `rust-toolchain.toml` still match.

The project's author wants to improve them in one place and have every project pick up the change, instead of copying it by hand (the project's author, 2026-12-19).

Two facts limit how they can be shared:

- **Node doesn't type-strip files under `node_modules`.** It stops with `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`. So a package that other projects install has to ship JavaScript, although the scripts here run as TypeScript (see [0006](0006-node-type-stripping.md)).
- **Some formats can't extend a file from a package.** That includes the agent rules in [`.claude/rules/`](../../.claude/rules/) and [`.agents/rules/`](../../.agents/rules/), and `deny.toml`, `clippy.toml` and `typos.toml`. The oxlint config and the tsconfig can.

## Decision

A new public repository holds the shared code as a pnpm workspace. It is published to npm under the `@claas.dev` scope, which the project's author owns, from GitHub Actions with trusted publishing and provenance (the project's author, 2026-12-19). Its source follows the same guidelines as this project, in erasable TypeScript, and the build compiles it to JavaScript with type declarations.

| Package | What it holds | How a project uses it |
| --- | --- | --- |
| `@claas.dev/oxlint-plugin` | The lint rules and their tests | `jsPlugins` in `.oxlintrc.json`; a project's extra verbs are a rule option instead of an edit to `words.json` |
| `@claas.dev/config` | The base oxlint config, tsconfig, oxfmt settings and pnpm supply-chain defaults | `extends` where the format has it, and a project's own settings on top |
| `@claas.dev/checks` | One command-line tool for must-use, links, dependencies, glossary, crate age and the module graph | Scripts in `package.json`, with the paths as options (the glossary's file, the source folder) |
| `@claas.dev/guidelines` | The guidelines, the agent rules, and `deny.toml`, `clippy.toml` and `typos.toml` | A `sync` command copies them in. `sync --check` fails when a copy is out of date or was edited by hand |

GitHub's reusable workflows live in the same repository (lint, format, typecheck, knip, typos, actionlint and zizmor, the Rust checks). A project calls them pinned to a commit hash, as [`docs/guidelines/workflows.md`](../guidelines/workflows.md) asks of every action.

- **The lint rules are named `claas.dev/<rule>`** in every project (the project's author, 2026-12-19), such as `claas.dev/no-else`, so a rule and its disable comments read the same everywhere.
- **The shared guidelines use neutral examples**, the way ebe's copy already does. Each project can add an "In this project" file per topic, with examples from its own code and the rules only it has (the project's author, 2026-12-19). The copied files carry a header that says where to edit them.
- **An update is a pull request in each project.** Dependabot bumps the packages and the workflows' hash, and `sync` brings the copied files up to date in the same pull request.
- **What stays in a project** is what only it needs. Here that's the iconset, the shapes, colors, transport and Content Security Policy builds, and the server's runner.

## Alternatives

- **Keep copying.** Dropped: the copies drift, and an improvement has to be made several times.
- **A Git dependency pinned to a commit** (`github:…#<sha>`), with nothing published. It would need a build step when installing, which the supply-chain settings only allow for listed packages, and Dependabot's support for it is weaker. The author chose npm and the `@claas.dev` scope (2026-12-19).
- **GitHub Packages.** It can stay private, but every install, in CI and in cloud sessions too, needs a token, even to read.
- **Git submodules or subtrees.** Not recorded whether they were weighed.
- **Sharing only the code and keeping each project's guideline text.** Dropped in favor of neutral shared text with a local file per project (the project's author, 2026-12-19). Otherwise the rules' wording would keep drifting while the rules themselves stay the same.

## Consequences

- **The shared repository is public**, since the packages are published on npm and other repositories call its workflows.
- **It has a compile step**, unlike the scripts here (see [0006](0006-node-type-stripping.md)). Its source still runs under Node's type stripping in its own tests.
- **The rule names change** from `week-budget-planner/<rule>` to `claas.dev/<rule>`, in `.oxlintrc.json`, in every disable comment and in the guidelines. That has to be checked before anything else: if oxlint doesn't accept a dot in a plugin's name, the name has to differ from the scope.
- **The scripts here, the guidelines and [`AGENTS.md`](../../AGENTS.md) change** to point at the commands and files that are now shared. This project switches first, since everything started here, and ebe and bunny-and-slyde follow, each in a pull request of its own.

## Still open

- The new repository's name.
- Releases: versions and changelogs through Changesets, or tags made by hand.
- Whether the `@claas.dev` packages are exempt from the week's wait in [`pnpm-workspace.yaml`](../../pnpm-workspace.yaml), or keep it as a safety net.
- Whether the repository is also a Claude Code plugin that ships the skills, such as going through findings, so `.claude/skills/` stops being copied too.
- Whether the metrics tool is shared.
- How far a project may differ: only through its local file, or also by turning off a shared rule with a reason, like a lint exception.
