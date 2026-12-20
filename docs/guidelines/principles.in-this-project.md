### The spec and the planner's words

The behavior and the design are in the spec ([`docs/SPEC.md`](../SPEC.md) lists its files in [`docs/spec/`](../spec/)). The words for things are in its glossary ([`docs/spec/glossary.md`](../spec/glossary.md)), and the code uses them too: "block" (never "tile"), "slot", "length", "placing" (never "armed"), "left to place", "over budget". If a new term is needed, add it to the glossary first. A test fails on a wrong name from the glossary's look-up column (`pnpm glossary`, [`scripts/check-glossary.ts`](../../scripts/check-glossary.ts)).

- **Least power here:** HTML does form validation natively; JavaScript does the planner's logic, storage and dragging.
- **Abbreviations:** `database`, not `db`; `length`, not `dur`; `--corner-extra-small`, not `--corner-xs`.
- **Technical words:** the database, the tab leader election and the service worker bring their own (leader, migration, connection, isolation).
- **The design system's names:** in CSS, Material's `.top-app-bar`, `.active-indicator`, `.drag-handle`, `.title-medium`, `--elevation-level-1`.
- **Code and copy:** the Settings page says "Theme", and the code says "color scheme", after the CSS `color-scheme` property whose values it stores.
- **Names at the edges:** `localStorage`, and Drizzle's `params` in a batch statement.

Functions, booleans and storage keys have naming rules of their own in [`docs/guidelines/typescript.md`](typescript.md).

### The pure core and its edges

- **The core:** `summarize`, `findFirstFreeSlot`, `layoutLanes`, `readActivityForm`, and the sanitizers and parsers. What can fail returns a `Result` instead of throwing (see Results in [`docs/guidelines/typescript.md`](typescript.md)).
- **The edges:** the database and storage, broadcasting between tabs, the DOM, the clock and new ids. The edge supplies `Temporal.Now.instant()` and `randomIds`, an `IdGenerator`, and a test passes a fixed time and ids it can predict.
- **It runs anywhere:** in a tab, in a worker, in a test, or twice, for an undo or a preview.
- **One action, one `now`:** an action starts at a user's click, an import or a message from another tab. The example week's `exampleLoadedAt` and the `createdAt` of the rows saved with it carry the same instant.
- **Return early:** `sanitizeActivities` and `sanitizeBlocks` each start with `if (!Array.isArray(input)) return []`. The broadcast service's silence check asks whether the provider is still within the limit, queries and returns, and only then handles the silence.
- **Two values:** `const mode = raw["mode"] === "day" ? "day" : "week"`. Three: `readLeftState` in [`src/activity/row.ts`](../../src/activity/row.ts) returns early for the first and ends in a ternary for the other two.
- **Declare before use:** the planner's `create` comes before the `open` that calls it, and a component's parts (`Surface`, `NotFound`) before the component that renders them. The broadcast service declares `answer` and `postError` before the listener that calls them. The planner's save fails, offers Retry, and Retry saves again: `save` passes its own retry into `saveNow`, so `saveNow` never names `save`.
- **One operation per `try`:** reading a stored plan is one `try` around `JSON.parse` that falls back to `createEmptyPlan()`, then `sanitizePlan(data, ids)` after it, so a parse error never quietly becomes an empty plan elsewhere. The broadcast service's `answer()` has one `try` for the call and one for posting its result.

### The planner's modules

- **Nouns:** the `Activity` type is in [`src/plan/activity/index.ts`](../../src/plan/activity/index.ts), an activity's default color and shape in [`src/plan/activity/look.ts`](../../src/plan/activity/look.ts), and a new block's default length in [`src/plan/block/length.ts`](../../src/plan/block/length.ts).
- **Singular names:** `slot`, `lane`, `migration`, `polyfill`, so `slot.findFirstFree()` reads as the slot module's function. Plural folders: `docs/`, `scripts/`, `examples/`, `e2e/`, `crates/`, `vite-plugins/` and `src/icons/`.
- **Split by meaning:** `broadcast.ts` became `broadcast/index.ts` and `broadcast/service.ts`. The stores became `storage/local.ts`, `storage/memory.ts` and `storage/database.ts`, each exporting `create()`. Import submodules directly, like `../plan/week` or `../broadcast/service`.
- **Features:** the week, the activities and the budget, and the technical ones: the database, the storage levels and broadcasting between tabs. The plan types are shared on purpose: the week, the activities and storage all use them.
- **A small edge:** [`src/storage/index.ts`](../../src/storage/index.ts) exports one `open()`, and the app never sees which store it got.
- **The package test:** `broadcast/` depends on nothing else in the app.
- **Dependencies go one way:** [`docs/MODULES.md`](../MODULES.md) draws which module imports which, generated from the imports by `pnpm modules`, and a test fails when the graph has a cycle or the drawing is out of date. `activity` and `week` once depended on each other: the Activities list needed placing, which lived in `week`, and the Week page, also in `week`, showed the Activities list. Placing became a module of its own (`placing`), and the Week page, which puts both together, moved to `page`.
- **Taken from elsewhere:** flashcut's tab leader and broadcast service.

### Where reasons are written

A dependency that shapes much of the code (the framework, the storage, the transport) gets a decision record in [`docs/decisions/`](../decisions/). An npm package says why in a line in [`docs/DEPENDENCIES.md`](../DEPENDENCIES.md), which a test keeps complete (`pnpm dependencies`), and a Rust crate in a comment beside it in [`Cargo.toml`](../../Cargo.toml). How a dependency is taken in safely is in [`pnpm-workspace.yaml`](../../pnpm-workspace.yaml) for npm and in [The supply chain](rust.md#the-supply-chain) in [`docs/guidelines/rust.md`](rust.md) for Rust.

### The planner's rules and where they're enforced

The planner's own rules have to hold everywhere, in every tab, after every import and in every stored file: a block is 15 minutes to a day long and starts on a slot, a block belongs to an activity that exists, a per-day budget counts 1 to 7 days, and an import never replaces the plan with something unreadable.

1. **Design time:** a block's length is a `Length`, not a `number`, so only `sanitizeLength` or the strict parsers can make one. A hue is one of the palette's literal values. The example week's state is a time (`exampleLoadedAt`) instead of a boolean that could disagree with it.
2. **Compile time:** a plain number where a `Length` goes, a `WeekMinute` passed as a `DayMinute`, or a block whose `activityId` is a `BlockId` doesn't compile.
3. **Build time:** drizzle-kit writes the database's `CHECK` constraints from the schema, and the schema takes its limits (`SLOT`, `MAX_LENGTH`, the palette, the shapes) from the same constants as the code.
4. **Test time:** the week arithmetic across midnight and the week's wrap, the first free slot, and what an import accepts and refuses.
5. **Review time:** whether a block should be allowed to last more than a day, or whether "1,5" should mean one and a half hours.
6. **Runtime:** `sanitizePlan` on everything loaded, the strict parsers on what the user types, the import checks, the database's `CHECK` constraints, and the browser's Content Security Policy and Trusted Types.
7. **Monitoring:** the app doesn't monitor anything yet: it has no backend to report to, and reporting would need the user's consent first (see [Browser permissions](../spec/security.md#browser-permissions) in [`docs/spec/security.md`](../spec/security.md)).

The checks that owe tests: `parseDecimal`, `parseBudgetMinutes`, `planFile.read` and `sanitizePlan` each have tests for valid input and for input they must refuse or repair, and the brand modules' one `brand()` assertion is only reached through them. The same goes for `isSqlValue`, the RPC proxy and Drizzle's `construct()`. How tests are chosen is in [`docs/guidelines/tests.md`](tests.md).

### Docs here

- **Diagrams** are worth it for the steps between tabs or between the page and a worker, and the states of a mode such as placing.
- **A test fails on a dead link:** [`scripts/check-links.ts`](../../scripts/check-links.ts) (`pnpm links`) checks that each linked file exists and each linked section is a heading that's there.
