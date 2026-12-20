# Dependencies

Why each npm package in [`package.json`](../package.json) is there (see [Dependencies](guidelines/principles.md#dependencies) in [`docs/guidelines/principles.md`](guidelines/principles.md)). `package.json` can't hold comments, so the reasons are kept here; a Rust crate keeps its reason as a comment beside it in the workspace's [`Cargo.toml`](../Cargo.toml). A test fails when a package has no row here, or a row names a package that isn't there (`pnpm dependencies`, [`scripts/check-dependencies.ts`](../scripts/check-dependencies.ts)).

Where a reason is already written down, the row links to it instead of repeating it. A choice that shapes much of the code has a decision record (see [`docs/decisions/`](decisions/)).

## What the app ships

| Package | Why |
| --- | --- |
| `solid-js` | The UI framework (decision record [0007](decisions/0007-solid-2.md)). |
| `@solidjs/web` | Solid's DOM rendering, which 2.0 moved out of `solid-js` (decision record [0007](decisions/0007-solid-2.md)). |
| `@tursodatabase/database-wasm` | SQLite in the browser, in OPFS (decision record [0002](decisions/0002-sqlite-in-the-browser.md)). |
| `drizzle-orm` | Typed queries and migrations over the tab leader's proxy (decision record [0003](decisions/0003-drizzle-over-a-proxy.md)). |
| `nanoid` | Short random ids from an alphabet without lookalikes (see [Data model](spec/data-model.md)). |
| `temporal-polyfill` | Temporal where the browser has none, loaded only there (see [Browser support](spec/browser-support.md)). |
| `@formatjs/intl-durationformat` | `Intl.DurationFormat` where the browser has none, loaded only there (see [Browser support](spec/browser-support.md)). |
| `@oddbird/popover-polyfill` | The Popover API where the browser has none, loaded only there (see [Browser support](spec/browser-support.md)). |
| `invokers-polyfill` | Invoker commands where the browser has none, loaded only there (see [Browser support](spec/browser-support.md)). |
| `core-js` | The iterator helpers, Set methods, disposal, `Promise.withResolvers()` and `URL.parse()` where the browser has none, each loaded only there (see [Browser support](spec/browser-support.md)). |

## What builds and checks it

| Package | Why |
| --- | --- |
| `vite` | The build and the development server. |
| `@solidjs/vite-plugin` | Compiles Solid's JSX in Vite, the 2.0 replacement for `vite-plugin-solid`. |
| `typescript` | The type checker, and the checker API our own checks ask (see [Formatting and linting](guidelines/typescript.md#formatting-and-linting) in [`docs/guidelines/typescript.md`](guidelines/typescript.md)). |
| `@types/node` | Node's types, for the scripts, the configs and the tests that Node runs. |
| `oxfmt` | The formatter. |
| `oxlint` | The linter. |
| `oxlint-tsgolint` | oxlint's type-aware rules, which run on TypeScript's checker. |
| `@claas.dev/guidelines` | The principles, Rust and workflow guidelines and `clippy.toml` shared with the author's other projects, copied in by `pnpm guidelines` and checked in CI by `pnpm guidelines:check`, with this project's own part in each `docs/guidelines/<topic>.in-this-project.md`. |
| `@claas.dev/configuration` | The lint and format settings and lint rules shared with the author's other projects, which [`oxlint.config.ts`](../oxlint.config.ts) and [`oxfmt.config.ts`](../oxfmt.config.ts) build on. |
| `knip` | Finds unused files, exports and dependencies. |
| `drizzle-kit` | Generates the database's migrations from the schema (see [`docs/guidelines/database.md`](guidelines/database.md)). |
| `@material/material-color-utilities` | Google's color math, which writes the color tokens (see [Design](spec/design.md)). |
| `svgo` | Optimizes the Material Symbols into the iconset ([`scripts/build-iconset.ts`](../scripts/build-iconset.ts)). |

## What tests it

| Package | Why |
| --- | --- |
| `vitest` | The unit tests (see [`docs/guidelines/tests.md`](guidelines/tests.md)). |
| `@vitest/coverage-v8` | Test coverage for the metrics ([`docs/METRICS.md`](METRICS.md)). |
| `@tursodatabase/database` | The same database in Node, so the repository's tests need no browser (see [Persistence](spec/persistence.md)). |
| `fake-indexeddb` | IndexedDB in Node, so the device's keys ([`src/device/key.ts`](../src/device/key.ts)) are tested in Vitest, with IndexedDB's own rules for transactions, the ones the key's "made once" depends on. Its own stand-in would test our assumptions about IndexedDB instead. No dependencies of its own. |
| `@playwright/test` | The browser tests (see [`docs/guidelines/tests.md`](guidelines/tests.md)). |
| `@axe-core/playwright` | axe's accessibility rules in the browser tests (see [Automatic accessibility checks](guidelines/tests.md#automatic-accessibility-checks) in [`docs/guidelines/tests.md`](guidelines/tests.md)). |
| `@stryker-mutator/core` | Mutation testing of the pure core (see [Mutation testing](guidelines/tests.md#mutation-testing) in [`docs/guidelines/tests.md`](guidelines/tests.md)). |
| `@stryker-mutator/vitest-runner` | Runs the mutation tests with Vitest. |
