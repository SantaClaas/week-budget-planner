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

The shared code moves into [SantaClaas/claas.dev](https://github.com/SantaClaas/claas.dev), which becomes the author's own monorepo: a pnpm workspace with the website, these packages and what else the author shares between projects (the project's author, 2026-12-19). The repository, the npm scope and the domain then share one name. The repository starts over: the website is rebuilt with Astro, only its content carries over, and every other choice there is made anew and recorded in that repository (the project's author, 2026-12-19). The packages are published to npm under the `@claas.dev` scope, which the project's author owns, from GitHub Actions with trusted publishing and provenance (the project's author, 2026-12-19). Its source follows the same guidelines as this project, in erasable TypeScript, and the build compiles it to JavaScript with type declarations.

| Package | What it holds | How a project uses it |
| --- | --- | --- |
| `@claas.dev/oxlint-plugin` | The lint rules and their tests | `jsPlugins` in `.oxlintrc.json`; a project's extra verbs are a rule option instead of an edit to `words.json` |
| `@claas.dev/configuration` | The base oxlint config, tsconfig and oxfmt settings | `extends` where the format has it, and a project's own settings on top |
| `@claas.dev/checks` | One command-line tool for must-use, links, dependencies, glossary, crate age and the module graph | Scripts in `package.json`, with the paths as options (the glossary's file, the source folder) |
| `@claas.dev/guidelines` | The guidelines, the agent rules, and `deny.toml`, `clippy.toml` and `typos.toml` | A `sync` command copies them in. `sync --check` fails when a copy is out of date or was edited by hand |

GitHub's reusable workflows live in the same repository (lint, format, typecheck, knip, typos, actionlint and zizmor, the Rust checks). A project calls them pinned to a commit hash, as [`docs/guidelines/workflows.md`](../guidelines/workflows.md) asks of every action.

- **The lint rules are named `claas.dev/<rule>`** in every project (the project's author, 2026-12-19), such as `claas.dev/no-else`, so a rule and its disable comments read the same everywhere.
- **The shared guidelines use neutral examples**, the way ebe's copy already does. Each project can add an "In this project" file per topic, with examples from its own code and the rules only it has (the project's author, 2026-12-19). The copied files carry a header that says where to edit them.
- **The website publishes the guidelines for agents and people**, as plain Markdown at stable addresses with an index such as `llms.txt`, one version per release. It doesn't replace the copies in a project: an agent loads [`.claude/rules/`](../../.claude/rules/) by path without the network, and a cloud session may not be allowed to reach the site.
- **Releases go through [Changesets](https://github.com/changesets/changesets)** (the project's author, 2026-12-19). A pull request that changes a package adds a short Markdown file saying which package changes, how much and why. A release pull request collects those files into each package's changelog and version. The commit messages carry nothing for it, so no conventional commits.
- **The week's wait stays each project's choice.** `pnpm-workspace.yaml` can't extend a shared file, and whether `@claas.dev` packages are exempt from the wait is decided per project (the project's author, 2026-12-19).
- **An update is a pull request in each project.** Dependabot bumps the packages and the workflows' hash, and `sync` brings the copied files up to date in the same pull request.
- **What stays in a project** is what only it needs. Here that's the shapes, colors, transport and Content Security Policy builds, and the server's runner.

### Room to adapt

Each project has to be able to adapt the shared pieces to what it needs, and those needs will turn up over time (the project's author, 2026-12-19). Nothing that adds a way to adapt is built before a project needs it, but nothing is built that would make adding one later harder:

- **Every package stands alone.** A project takes the ones it wants, and no package requires another, or pulls one in as a bundle.
- **The project's own settings come last and win**, where the format lets it extend: a project's `.oxlintrc.json` and `tsconfig.json` extend the shared ones and change what they need.
- **Rule options and the command-line tool take named options**, so a new option is an addition and doesn't break a project that doesn't use it.
- **`sync` reads a settings file from the first release**, even while it holds almost nothing, so that later options, such as leaving one copied file to the project, have a place to go.
- **The shared text names no project**, and a project's own examples and rules go in its local files, which `sync` never touches.
- **Versions follow semver** and projects pin them exactly, so a change that breaks a project is a major version that it picks up when it chooses.

## Alternatives

- **Keep copying.** Dropped: the copies drift, and an improvement has to be made several times.
- **A Git dependency pinned to a commit** (`github:…#<sha>`), with nothing published. It would need a build step when installing, which the supply-chain settings only allow for listed packages, and Dependabot's support for it is weaker. The author chose npm and the `@claas.dev` scope (2026-12-19).
- **GitHub Packages.** It can stay private, but every install, in CI and in cloud sessions too, needs a token, even to read.
- **A repository of its own**, such as `standards`. It would keep the site's dependency updates apart from the packages', but the author wants the guidelines on the website too, so one repository holds both (2026-12-19).
- **GitHub's `.github` repository**, the name GitHub gives an account's defaults (issue and pull request templates). It only covers what GitHub reads, not packages or a site.
- **Git submodules or subtrees.** Not recorded whether they were weighed.
- **Sharing only the code and keeping each project's guideline text.** Dropped in favor of neutral shared text with a local file per project (the project's author, 2026-12-19). Otherwise the rules' wording would keep drifting while the rules themselves stay the same.

## Consequences

- **The shared repository is public**, since the packages are published on npm and other repositories call its workflows.
- **It has a compile step**, unlike the scripts here (see [0006](0006-node-type-stripping.md)). Its source still runs under Node's type stripping in its own tests.
- **The rule names change** from `week-budget-planner/<rule>` to `claas.dev/<rule>`, in `.oxlintrc.json`, in every disable comment and in the guidelines. That has to be checked before anything else: if oxlint doesn't accept a dot in a plugin's name, the name has to differ from the scope.
- **The scripts here, the guidelines and [`AGENTS.md`](../../AGENTS.md) change** to point at the commands and files that are now shared. This project switches first, since everything started here, and ebe and bunny-and-slyde follow, each in a pull request of its own.

## Still open

- **Skills through a Claude Code plugin.** The repository can also be a plugin marketplace, so a project lists it in `.claude/settings.json` (`extraKnownMarketplaces`, `enabledPlugins`) and gets its skills at a version it pins by commit: going through findings, writing a decision record, running `sync`. A plugin can't bring rules: Claude Code's [plugins reference](https://code.claude.com/docs/en/plugins-reference) lists no rules folder and says a `CLAUDE.md` in a plugin isn't loaded. So the guidelines stay files that `sync` copies into [`.claude/rules/`](../../.claude/rules/), which also serves [`.agents/rules/`](../../.agents/rules/) and agents other than Claude Code. A skill can name `paths` too, but whether that loads it as reliably as a rule is to be tried before anything depends on it.
- **Two runtime libraries:** the iconset build (`scripts/build-iconset.ts`) and the typed broadcast channel. The broadcast channel is in flashcut and here, and is on its way into bunny-and-slyde. It started in [meal](https://github.com/SantaClaas/meal) (`app/src/broadcast.ts`, from 2025-12-08), as typed messages over one channel with a Solid hook to listen (the project's author, 2026-12-19). Both would be packages of their own in the same workspace, such as `@claas.dev/iconset` and `@claas.dev/broadcast`, with their own versions. A repository of their own would only be worth it for a different audience. The broadcast channel ships in apps, so it has stricter rules than the tools: no dependencies, small, and its API kept stable.
- Whether the metrics tool is shared.
