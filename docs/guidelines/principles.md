<!-- Copied from @claas.dev/guidelines by `claas-dev-guidelines sync`; don't edit it here.
Change the shared text in claas.dev (packages/guidelines/guidelines/principles.md), and this project's
additions in principles.in-this-project.md beside this file. -->

# Principles

How code is named, split and kept honest, whatever the language. The other guidelines beside this file add what's specific to one kind of code. These are guidelines, not laws: follow them by default, and when one doesn't fit, say why in the change.

**This is an idealistic document.** It describes the code we strive for, not code we expect to reach perfectly. Falling short of it in places is normal; the direction is what counts. And as with the severability clause in a contract, if one guideline turns out wrong, or doesn't hold in some case, that doesn't void the others: set that one aside, say why, and the rest still apply.

A project's behavior and design belong in its spec, and the words for its things in a glossary, which the code uses too (see [Names](#names)).

## The consumer's needs come first

**Start every piece of work at the needs of whoever consumes it.** In an application people use, that's the user. For an API it's the program on the other side, and the same holds between any two machines. The interface follows from those needs: the user interface from what the user needs, and an API's contract from what its consumer needs. The types, the data and the structure behind it follow from the interface in turn.

Working the other way round, from the backend or a data model toward the screen, builds abstractions nobody asked for. When they don't fit, the interface is usually what gets bent, because it's the harder part to change. That's how an app ends up fetching more than it shows, or making several calls where one would do, and the people using it pay for that.

**It outranks every other guideline here.** We build applications so that people can solve their problems with them. Backend architecture, code "cleanness" and other metrics that look good in a review don't matter if they get in the way of that. When a guideline in this file and the consumer's needs pull in different directions, the needs win, and the change says why. A good user experience is what it looks like when those needs are met.

The other goals an application can have lead back to its consumers too:

- **Earning money** follows from an app that gives people value, not the other way round.
- **Keeping running costs down** keeps the project, or the organization behind it, alive, so it can go on serving its users.
- **Laws** come from the norms a society agreed on, ideally through a democratic process, and they're meant for the common good, which includes the people who use the app. So do the norms nobody enforces that we follow, knowingly or not.
- **Maintainability, speed, security and keeping the user's data safe** matter because users need them, now and in later versions.

This is the same direction as "Bottom-up" under [Refactoring](#refactoring): start with the specific thing in front of you, what the consumer needs, and let the structure come out of it.

## The rule of least power

**Solve a problem with the least powerful language that can solve it** ([The Rule of Least Power](https://www.w3.org/2001/tag/doc/leastPower.html), a W3C TAG finding by Tim Berners-Lee and Noah Mendelsohn). A declarative language says _what_, so anything can read and reuse it: the browser, a screen reader, a search engine, reader mode, a translation tool, a tool nobody has written yet. A program in a Turing-complete language says _how_, and you usually have to run it to know what it does. In the finding's words: "Powerful languages inhibit information reuse." Less powerful languages are also easier to secure.

In a web app that order is HTML, then CSS, then JavaScript:

- **HTML** holds the structure and the meaning, and does natively what it can: `<dialog>`, `popover`, `<details>`, form validation, links that navigate.
- **CSS** draws: looks, layout, states and motion (`:has()`, `:user-invalid`, transitions, container queries), instead of a script that toggles classes or measures elements.
- **JavaScript** does what only it can: the app's logic, storage, dragging. Where it touches the page, it sets state (an attribute, a value) and leaves the drawing to CSS.

## Names

**Name things for what they are.** A name should tell a reader what the thing is or does without opening it.

- **No abbreviations.** Write `button`, not `btn`; `database`, not `db`; `parameters`, not `params`; `length`, not `len`; `--corner-extra-small`, not `--corner-xs`. Very common abbreviations that read as words are fine, such as UUID, URL, ID or API. Units in UI copy ("1 h 30 min") are copy, not names.
- **Use the glossary** for the project's own words, in the copy and in the code alike. If a new term is needed, add it to the glossary first. A glossary can list the wrong names people reach for beside each term, so a check can fail on them.
- **Technical code has its own domain.** The database, a leader election between tabs or a service worker bring their own words (leader, migration, connection, isolation), and code there uses them. The code doesn't have to follow the users' language everywhere. Balancing user requirements and technical requirements is part of the job, and it's why code isn't just generated from a description.
- **Use the platform's or the design system's own name** when it has one, such as Material's in CSS: `.top-app-bar`, `.active-indicator`, `.drag-handle`, `--elevation-level-1`.
- **Code can name a thing differently from the copy.** Where the copy uses a word that's easier for people and a technical concept already has a name, the code uses the technical name: a settings page says "Theme", and the code says "color scheme", after the CSS `color-scheme` property whose values it stores. Code has to be clear from a technical point of view first. Copy also changes more often than code, so code names shouldn't follow every rewording.
- **The rules stop at the edges.** They apply inside the code we control. At the edges of the application, names belong to the other side: browser and library APIs (`localStorage`, a query builder's `params`), file formats, network messages and data on disk. We can't rename those, so use them as they are, and say so in a comment where it isn't obvious. Abbreviations are fine there when they help the edge, for example to save space on the wire or on disk. Away from the edges, use names people understand, not the names someone chose for an outside API.

Functions and booleans have naming rules of their own in each language's guidelines.

## Functions

### A pure core, with side effects at the edges

**Write the logic as pure functions.** A pure function gets everything it needs as its arguments and gives everything it does back as its return value. The same input always gives the same output, and nothing outside the function changes: no clock, no randomness, no storage, no DOM, no network, no changes to its arguments. Parsers, validators, the calculations behind what a screen shows and the decisions of a protocol all work this way. What can fail returns a `Result` instead of throwing.

**Side effects live at the edges, and only where they can't be avoided:** the database and storage, messages between tabs or machines, the DOM, the clock, new ids. The code at an edge gathers the input, calls the pure core, and applies what comes back, and it stays thin so there's little in it to go wrong. This is the same edge as the funnels in [Vertical first](#vertical-first) below. Gary Bernhardt calls the shape "functional core, imperative shell" ([Boundaries](https://www.destroyallsoftware.com/talks/boundaries)).

Why it's worth it:

- **A pure function is tested with input and expected output**, with no setup, no mocks and no browser. That's why the project's rules can be checked at test time (see [Where rules are enforced](#where-rules-are-enforced)), and why most of the tests are fast unit tests.
- **It can be understood on its own.** Everything that affects it is in its signature, so a reader, a reviewer or the compiler sees it all. A bug in it can't depend on what ran before or in another tab.
- **It can run anywhere**: in a tab, in a worker, in a test, or twice, for an undo or a preview, without harm.

**When the core needs something impure, pass it in.** A function that needs the current time takes it as an argument, and one that makes new ids takes a generator for them. The edge supplies the clock and real ids. A test passes a fixed time and ids it can predict, so it can check the exact result.

**One action, one `now`.** Read the clock once, where an action starts (a user's click, an import, a message from another tab), and pass that instant down to everything the action records. Then everything written for one action carries the same time and reads as one moment. Read deeper down, each record gets a time a few milliseconds apart, which is noise at best and breaks comparisons at worst. Pass it only where something records or compares a time; a function that doesn't need one doesn't take one. Measuring how long something takes is different: a timeout or a heartbeat reads a monotonic clock at the edge where it waits.

**Purity is seen from the outside.** Inside, a function may build a map, push into a new list or loop with a counter: nobody else can see it, so it's still pure to its callers. What it must not do is change what it was given or anything that outlives the call.

### Return early instead of `else`

**Handle the special cases first and return**, or `continue` in a loop, so the main path runs down the left edge without nesting. An `else` usually means a function does two things in two branches. Then give the branch a function of its own that returns early, and call it. A function that reads a list from stored data starts with "if this isn't a list, return an empty one", and only then reads the items.

**Put the shorter branch in the `if`.** When a function ends in two branches, the short one goes inside the `if` and returns, and the long one follows unindented. Turn the condition around if that's what it takes: a check for a peer that went silent asks whether the peer is still within the limit, handles that and returns, and only then handles the silence.

The lint rule `claas.dev/shorter-branch-first` fails on an `if` whose block ends the scope (with `return`, `throw`, `continue` or `break`) and holds more lines of code than the statements after it. It counts lines, not statements, since one statement can span many and the cost is the indented code a reader has to scan; the formatter decides every line break, so the same code always counts the same. Comments and the statement that ends the block don't count, so a guard whose only statement is a long `throw` passes.

**Choosing between two values is a ternary**, not an `if` with an `else`: `const mode = raw["mode"] === "day" ? "day" : "week"`. A choice between three values isn't a ternary inside a ternary, which is hard to follow: give it a function that returns early for the first case and ends in a ternary for the other two. The lint rule `no-nested-ternary` fails on a nested one.

The lint rule `claas.dev/no-else` fails on every `else`. Where one really is the clearest way to write it, disable the rule on that line and say why.

### Declare before use

**Everything is declared above its first use**, as in F#: types, constants, helpers, then the code that puts them together, with the module's exported entry point last. A file then reads bottom-up, from the small pieces to what they're for, the same direction as [A pure core, with side effects at the edges](#a-pure-core-with-side-effects-at-the-edges): by the time a reader reaches a function, everything it calls is already known. A `create` comes before the `open` that calls it, and a component's parts come before the component that renders them.

- **It holds inside functions too.** A helper a closure calls is declared above the closure, even when the closure only runs later: a message listener's helpers come before the listener.
- **Type references count**, so a type is declared above the types and signatures that use it.
- **Two functions that call each other** can't both come first. Break the loop the way a module cycle is broken (see [Coupling](#coupling)): move the decision up into the one function that owns it, or pass the function down as a parameter. A save that fails offers Retry, and Retry saves again: `save` passes its own retry into `saveNow`, so `saveNow` never names `save`, and `save` only refers to itself, which is declared by the time it runs. Where neither fits, the later call disables the rule on its line and says why, as F# marks such a pair with `rec … and`.
- **The order of modules** is F#'s other half: there a file can only use the files listed above it. Here the module graph does that job: dependencies go one way (see [Coupling](#coupling)).

The lint rule `no-use-before-define` checks it, with functions, classes, variables and types all counted, type references included.

### One operation per `try`

**A `try` wraps the one operation that can fail, and its `catch` handles that failure.** A `catch` can't tell the error it was written for from any other: around more code, it also catches a programming mistake, such as a typo or a wrong assumption, and handles it like the expected failure of the API being called. The mistake then never shows up where it happened, and sometimes never at all, like a parse error that quietly becomes empty data. Kept to one operation, everything else throws where it went wrong, which is what we want to see.

- **What isn't an exception isn't thrown.** A missing method or an invalid value is checked and returned early, or comes back as a `Result`, instead of being thrown only to reach the `catch`.
- **Code that continues after the `try` reads its value from a `let` outside it.** The `catch` returns, rethrows or assigns a fallback to the same variable, so after the `try` it always has a value, and the rest of the function runs without nesting. TypeScript checks that: declared without `undefined` in its type, a `let` that a path leaves unassigned is a compile error where it's read.

  ```ts
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return createDefaultSettings();
  }
  return readSettings(data);
  ```

- **Two operations that fail differently get a `try` each**, usually in functions of their own: one `try` for a call, one for posting its result.
- A `try` works like an `if`: a branch, and nesting when it grows. So the same rules apply as for `else` above.
- **A cleanup that has to run however a scope ends is tied to the scope**, not to a `try` around the code that uses the resource. In TypeScript that's a `using` declaration, in Rust a value's `Drop`.

The lint rule `claas.dev/one-operation-per-try` fails on a `try` block with more than one statement, or with one that branches or loops. When several statements belong together because they commit or roll back as one, like a transaction's, that's usually a resource: make it a disposable instead of widening the `try`. Where that doesn't fit, disable the rule on that line and say why.

## Modules

**Name a module for what it is.** There are no catch-all folders such as `lib`, `utils`, `shared`, `common` or `helpers`. All code is shared and all of it is useful, so those names say nothing.

**A module belongs to one noun.** Names like `types`, `defaults`, `constants` or `helpers` group code by what kind of code it is, across every noun, which is a horizontal layer in small (see [Vertical first](#vertical-first)). A default only ever applies to one noun, and so does a type: each lives with the noun it's about. An `Order` type lives in the `order` module, and an order's default status beside it.

**Name a module in the singular**: `slot`, `lane`, `migration`, `polyfill`. A module is one concept, and its functions drop its noun, so a namespace import reads as that concept: `slot.findFirstFree()` is the slot module's function, where `slots.findFirstFree()` reads like a list of slots. Plural names stay only where they belong to a convention at the edge: the repository's folders that people and tools expect (`docs/`, `scripts/`, `examples/`, `e2e/`, and `crates/` for Rust), a plugin folder named after its tool (`vite-plugins/`), and folders that hold assets rather than code, such as `icons/`.

**Split by meaning when a file grows.** A file becomes a folder of the same name, with an `index.ts` and submodules beside it: `broadcast.ts` becomes `broadcast/index.ts` and `broadcast/service.ts`. If `broadcast/logger.ts` grows too, it becomes `broadcast/logger/index.ts` with its own submodules. `broadcast.ts` and `broadcast/index.ts` mean the same module.

**Group by a repeated noun, and don't repeat it.** Files like `local-storage-store.ts`, `memory-store.ts` and `database-store.ts` share a noun, so they belong together under it, and the files drop it: a `storage` module already says what they are, so they become `storage/local.ts`, `storage/memory.ts` and `storage/database.ts`, with no extra `store/` folder. Each exports `create()`.

**No index files that only re-export.** Import submodules directly, like `../storage/local`. That works like importing a public submodule in Rust. An `index.ts` holds the module's own code, not a list of names from its submodules.

### Vertical first

**Split by feature before splitting by layer.** Splitting by noun tends to cut the code vertically, by feature, rather than horizontally, by layer (all the components, all the queries, all the helpers).

A feature isn't only something users see. Technical requirements are features too: the database, the storage levels, messages between tabs. Each is a pillar of its own.

Picture the features as pillars. Horizontal functionality runs through them like fibers threaded through the pillars, and the fibers can be adjusted to fit each one. A pillar can split into sub-features, which are its submodules in the file tree. Together they grow like a tree, or seen the other way up, like roots, with the horizontal fibers threaded between them. The branches get finer the deeper they go: a feature at the top, narrower sub-features below it, and small, specific pieces at the ends. The other way round, the layers are bars, and every feature has to be threaded through them. Code that many features' paths run through is hard to change and hard to delete, so it fails the package test (see [Coupling](#coupling)).

What stays solid, in the centre, are the features. The horizontal parts adjust to them, not the other way round: don't force a feature into the shape of an existing layer _auf Gedeih und Verderb_ (come what may).

This doesn't mean avoiding shared code. Sometimes a horizontal connection can't be avoided, or it's simply where the code leads, like the data types that the screens and the storage all use. Then it's a deliberate piece in its own module, shaped by the features that use it.

**Unavoidable layers tend to sit at the edges.** Where the application meets the outside (the database file, the stored format, the network), many paths have to come together, so the layer there works as a funnel. A funnel can turn into a bad bottleneck when it ties too much together, like one repository that every feature's save has to go through. Keep what passes through an edge small, and let each feature own as much of its side of it as it can.

For example, in Rust's axum every endpoint goes through a router, so the router is where the features meet. Instead of exporting every handler and listing them all in one top-level router, each module builds its own `Router` with its handlers and sub-routers and exports only that. `main` then puts together a few routers (`merge`, `nest`) instead of every small branch. The handlers stay private, a feature can be removed with its folder and one line, and the routers nest the same way the modules do. A storage module can work the same way: it exports one `open()`, and the app never sees which store it got.

### Coupling

**Export as little as possible.** TypeScript can't enforce visibility the way Rust modules do, so it's a habit, not a rule the compiler checks. A name that's only used inside its file stays unexported. Types that only describe another export's signature usually don't need exporting either.

**The package test.** A module is split well when it, with all its submodules, could be shipped as its own package, or deleted, without touching much else. A module for messages between tabs, for example, depends on nothing else in the app.

**Dependencies go one way.** Two modules never import from each other. When they'd need to, the shared piece usually belongs in a module of its own. A project can draw which module imports which from the imports and fail a test on a cycle. When a list and a page once depended on each other, because the list needed a mode that lived with the page and the page showed the list, the mode became a module of its own, and the page that puts both together moved out.

### Code taken from elsewhere

Code adapted from another project starts out as it was and then follows these guidelines like any other code. Say where it came from in a comment at the top.

## Dependencies

**Say why a dependency, and why not.** A library brings work someone else has done and keeps up, and with it code we didn't write, can't review in full, and have to update; our own code is the other way round. Neither is the default. Keeping the project small is one reason to weigh, not the deciding one, and writing everything ourselves isn't a goal either. What matters is that the choice names its reason, where the next reader will look for it:

- **A dependency that shapes much of the code** (the framework, the storage, the transport) gets a decision record, with what else was weighed.
- **Every other dependency says in a line why it's there:** a Rust crate in a comment beside it in `Cargo.toml`, an npm package in a list of the project's own, since `package.json` holds no comments. A check can fail on a package without its line.
- **Our own code where a library exists** names the library at the top of the module and says why it wasn't taken: it doesn't fit how the code is called, it needs an adapter that costs more than the code it saves, or it doesn't do what the case needs.

How a dependency is taken in safely, with exact versions, a week's wait for new releases and the checks, is in the package manager's settings and in the language's guidelines.

## Refactoring

**Bottom-up.** Start with the details: write the specific code each case needs and get it working. Structure comes out of that code, not from a plan drawn up before it. The first details are the consumer's (see [The consumer's needs come first](#the-consumers-needs-come-first)): the code a screen or a contract needs to serve them.

**Compress when it starts to repeat.** Around the second or third time the same thing shows up is when it starts making sense to think about pulling it out. That's a point to think, not a rule. Other reasons to do it can make it earlier or later: a file that has grown too big to read gets split by meaning before anything repeats, and code that only looks alike but means different things stays apart.

**Compress by meaning, not by text.** The aim is less duplicated meaning: code that does the same thing goes through the same path, and code that is unique stays plain and next to where it's used. Shorter text often follows, but it isn't the goal.

**Let the names come from the code.** Modules, types and grouped functions are what you get after compressing real code. When a noun keeps coming back with different verbs, that noun becomes a module, and its functions drop the noun. This is how the names end up matching the language of the problem.

This is close to what Casey Muratori calls [semantic compression](https://caseymuratori.com/blog_0015), or compression-oriented programming. He avoids the word "refactoring", which he calls "a ridiculous term". His rule is "make your code usable before you try to make it reusable": type out exactly what each case needs, get it working, and pull out the shared part once it repeats. In his example, the variables and calls a UI panel kept repeating became a `Panel_Layout` struct with `row()`, `push_button()` and `complete()`. Its methods don't repeat "layout", just as module functions don't repeat their module's noun.

## Where rules are enforced

A project's own rules (a value stays in its range, a reference points at something that exists, an import never replaces the data with something unreadable) have to hold everywhere, in every tab, after every import and in every stored file. **Enforce each rule at the earliest stage that can enforce it.** The earlier the stage, the cheaper a mistake: the editor marks it while it's typed, instead of a user finding broken data later. In order:

1. **Design time.** Shape the types so that breaking the rule can't be written at all. A length is a `Length`, not a `number`, so only its parser can make one. A color is one of the palette's literal values. A state that has a time is that time, instead of a boolean that could disagree with it. What can't be represented needs no check anywhere else.
2. **Compile time:** the compiler and the lint, on every edit and in CI. A plain number where a `Length` goes, one id where another kind of id goes, or a call whose `Result` is thrown away doesn't compile.
3. **Build time:** what the build derives from the rules, so the copies can't drift apart by hand, such as a database's `CHECK` constraints generated from the schema, which takes its limits from the same constants as the code.
4. **Test time:** what the compiler can't prove: the parsers that turn raw input into checked values, arithmetic at the edges of its range, and what an import accepts and refuses.
5. **Review time:** whether a rule is the right rule. No tool can say whether a value should be allowed past a limit, or whether "1,5" should mean one and a half.
6. **Runtime**, last, as a safety net, not the plan: the app's checks at its edges (on everything loaded, on what the user types, on imports), and the checks the platform makes for us (a database's constraints, the browser's Content Security Policy).
7. **Monitoring**, after release: what only real use shows. How often loaded data needs repairing, how often imports are refused and which errors users run into tells us whether a rule is wrong, or whether some version wrote data it shouldn't have. Reporting needs the user's consent first.

**An exception to the type checks moves a rule to a later stage, so it owes a test.** A type assertion (`as`, `!`), a `@ts-expect-error` or a disabled lint rule takes a rule out of compile time. It's like `unsafe`, `unwrap()` or `expect()` in Rust: not bad in itself, but the tool for when the developer knows something is safe and the compiler can't prove it. The proof then becomes the developer's job, in two parts:

- **Say why it's safe**, in the comment the lint requires, the way Rust code puts a `// SAFETY:` comment on an `unsafe` block.
- **Make the reason a test**, so it can't change under our feet. The runtime check that replaces a compile-time proof gets unit tests, including the cases it rejects: the parsers each have tests for valid input and for input they must refuse or repair. The same goes for type guards, and for code that leans on a library's runtime behavior past its types.

## Docs

**Guidelines and the spec say how things are, not how they got there.** They should read the same in a year: a rule, why it holds, and an example that's easy to follow on its own. What a change found and renamed, how many places a new rule reported, and which version came before belong in the commit and the pull request, where the history is kept. A decision record is the exception, since its point is why a choice was made.

**Draw diagrams in Mermaid**, in a `mermaid` code block in the Markdown. GitHub and most editors render it, and it stays text: it changes in the same diff as the prose around it, and a review sees what changed. Use a diagram where prose makes the reader build a picture in their head: how data structures relate, the steps between tabs or between the page and a worker, a decision with several outcomes, the states of a mode. Don't draw what a list already says plainly. Render a new diagram once before committing, since a syntax error only shows as an error box on GitHub.

**Link the files the docs mention.** In Markdown, a file or folder named in the text is a relative link, with the path in code, written `` [`docs/spec/glossary.md`](../spec/glossary.md) ``. The link works on GitHub and in editors, and a broken one shows that a file moved. Write the path from the repository root so it reads the same in every doc, and make the link relative to the doc it's in. Paths that are examples or patterns rather than real files (`broadcast/index.ts`, `*.test.ts`) stay plain code.

**Link the section a reference names, too.** "See Joining in The sync protocol" makes the reader open the file and search. Link the section by its anchor, in another file or in the same one: `[Joining](sync.md#joining) in [The sync protocol](sync.md)`, and `[Deleting](#deleting)` within a file. GitHub makes the anchor from the heading: lower case, spaces as hyphens, punctuation dropped. Where the reference is to something that isn't a heading, such as a bullet, link the nearest heading above it and name the thing in words. A link inside a Mermaid diagram doesn't render, so text there stays plain.

**A check can fail on a dead link**, reading every Markdown file and checking that each linked file exists and each linked section is a heading that's there, so a file that moved or a heading that was reworded shows up where it broke. It doesn't follow links to other sites: that needs the network, and a site being down would fail the tests.

## In this project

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
