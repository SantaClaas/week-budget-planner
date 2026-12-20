---
paths:
  - "**/*.ts"
  - "**/*.tsx"
  - "**/*.js"
---

# TypeScript

How TypeScript (and the little plain JavaScript) in this project is named, typed, formatted and checked. It adds to [`docs/guidelines/principles.md`](principles.md), which always applies.

## Names

### Functions

**A function starts with a verb in the imperative mood**, usually followed by the noun it acts on: `openStorage`, `loadPlan`, `saveColorScheme`, `moveBlock`.

**Repeated nouns point to a module.** When several functions share a noun (`openStorage`, `readStorage`, `wipeStorage`), that noun may want to be a module of its own, with the functions inside it. The module name already says the noun, so the functions inside drop it: the `storage` module exports `open`, `read` and `wipe`. It's the noun after the verb that groups functions, never the verb: `createActivityId` and `createBlockId` are two nouns, which belong with the activity and the block, each in its own `id` module.

The lint rule `claas.dev/no-shared-noun` (from [`@claas.dev/oxlint-plugin`](https://github.com/SantaClaas/claas.dev/tree/main/packages/oxlint-plugin)) fails on three or more functions a module exports, or methods of one type, whose names go on from their verb with the same noun, the first word after the verb. Its message asks for a module of that noun, or, where the module already is that noun, for the functions to drop it.

- **Three, not two:** the guidelines wait for about three repeats before pulling something out (see Refactoring in [`docs/guidelines/principles.md`](principles.md)).
- **Only what a module exports:** functions it keeps to itself are how it works inside, and a module's split shows in what it offers.
- **It goes by shape.** It compares words, not meaning, so `sanitizeDayIndex` and `sanitizeDayStart` share `Day` although one is about where a block is and the other about the day hours. Splitting by the noun is usually right all the same. A name someone else chose, such as the `Storage` interface's `getItem`, `setItem` and `removeItem` in a test's stand-in, disables the rule on its line and says why. Words that only join a verb to what follows (`For`, `To`, `Until` and the like) aren't nouns.

**Resolve clashes at the import.** Rust writes `storage::open`. TypeScript has no module paths at call sites, so the import puts the noun back:

- A renamed import goes back to verbNoun: `import { open as openStorage } from "./storage"`. Not `storageOpen`: without Rust's `::` between them, "open" can read as an adjective instead of a verb.
- A namespace import keeps the module name in front, like a Rust path: `import * as jsonFile from "./json-file"`, then `jsonFile.read(file)`. The storage stores use this: `local.create()`, `memory.create()`, `planFile.parse(text)`.

The lint rule `claas.dev/function-starts-with-verb` (from [`@claas.dev/oxlint-plugin`](https://github.com/SantaClaas/claas.dev/tree/main/packages/oxlint-plugin)) fails on a function whose name doesn't start with a verb. It checks function declarations, functions assigned to a `const`, class methods, and the methods of our own interfaces and types. It splits the name at the first capital and looks the first word up in the verbs of the plugin's [`words.json`](https://github.com/SantaClaas/claas.dev/blob/main/packages/oxlint-plugin/src/words.json) (see Words below). When a name starts with a verb that isn't on the list, add the verb there, in claas.dev, instead of disabling the rule. When the word isn't a verb, rename the function. It skips names that start with a capital (components and classes), predicates (`is`, `has`, `can`, see [Booleans](#booleans) below), event handlers (`on`, as in `onMove`, after the platform's `onclick`), and Solid's derived values: functions without parameters inside another function (`const days = () => layoutWeek(plan)`), and accessors without parameters in a type (`plan: () => Plan`). An object literal's methods aren't checked, since the type the object fills names them, often a library's (Vite's `configResolved`), and where that type is ours, the type is checked instead. Lint plugins see no types and the rule knows only words, so a word that is both a noun and a verb (`change`, `list`, `merge`) passes either way, and so does a nested function without parameters that isn't a derived value. A name that belongs to a library, such as the Turso methods described in [`src/database/connection.ts`](../../src/database/connection.ts) or Solid's `ref`, disables the rule on its line and says why.

### Words

**The naming rules share one list of words**, the plugin's [`words.json`](https://github.com/SantaClaas/claas.dev/blob/main/packages/oxlint-plugin/src/words.json): the verbs a function may start with, the auxiliary verbs a boolean starts with (`is`, `has`, `can`), and the prepositions, among them the `on` of a handler. A test holds each list sorted and lowercase, with no word in two lists.

**The lists are the project's choices, not a dictionary.** A dictionary takes nearly every noun for a verb too ("budget", "block", "plan", "day"), so with one `blockDay` would pass as a function name. A word goes on a list when the code needs it there: add the verb a new function starts with, rather than disabling a rule.

### Booleans

**A predicate is a question.** Functions, variables and fields that hold a boolean start with `is` and, where it reads well, end on an adjective: `isFree`, `isOvernight`, `isStored`, `isDatabaseUsable`, `isRangeOverlapping`. Use `can` or `has` only when `is` would sound really awkward. Type guards read the same way: `isTheme(value)`.

**The `is` tells a boolean from a truthy value in a condition.** JavaScript tests any value for truth, so `if (selected)` could check a boolean, or a block that may be `undefined`, or a count that may be `0`, and each one fails differently: `0` and `""` are falsy although they are values. With the prefix, `if (isSelected)` is a yes-or-no question and `if (selectedBlock)` is a check for a value that may be missing, and a reader sees which one it is without looking up the type.

**Names say what a value means, not its type.** `blocks`, not `blockArray`; `name`, not `nameString`; `activitiesById`, not `activityMap`. The type is already in the type, the editor shows it, and it can change (an array becomes a `Set`) while the meaning stays. Booleans are the one exception, for the reason above: in a condition, the name is all there is to tell a boolean from a value that's merely truthy.

**Stored booleans are probably something else.** In data that is stored or sent (the database, file formats, messages), a boolean often hides a richer type ([That boolean should probably be something else](https://ntietz.com/blog/that-boolean-should-probably-be-something-else/), Nicole Tietz-Sokolskaya):

- **A datetime**, when an action has to happen for the value to change and it only changes once: store when it happened (`confirmedAt`, null until then) instead of `isConfirmed`.
- **An enum**, when the boolean says what kind something is or what state it's in, or when several booleans are mutually exclusive or change together: a `status` or `role` instead of `isFailed`, `isQueued` and `isAdmin`. Enums can grow new cases, and the compiler finds the places that need to handle them.

Inside a function, a boolean for a condition is fine. Naming a long condition with one is often clearer, and it doesn't need anything more.

The lint rule `claas.dev/boolean-starts-with-auxiliary-verb` (from [`@claas.dev/oxlint-plugin`](https://github.com/SantaClaas/claas.dev/tree/main/packages/oxlint-plugin)) fails on a boolean whose name doesn't start with `is`, `has` or `can`. It sees no types, so it goes by what the code writes down: a `boolean` annotation, a type guard, or a value that can only be a boolean, such as a comparison or a `!`. A function named for what it does may still return whether it worked (`runCommand(): boolean`). A name someone else chose, such as a field of a format at an edge, disables the rule on its line and says why.

### Properties

**A property doesn't repeat its type's name.** In a `Budget`, the minutes are `minutes`, not `budgetMinutes`: the type already says whose minutes they are, and `budget.minutes` reads as it should where `budget.budgetMinutes` says it twice. The same name is right where the type doesn't say it: an `Activity` has `budgetMinutes`, since its minutes could be anything else of an activity's. Clippy's `struct_field_names` asks the same of a Rust field (see Lints and formatting in [`docs/guidelines/rust.md`](rust.md)).

**Nor is it read from a variable of its own name.** `stream.stream` says one name twice, whatever the type is called. Usually the variable wants the better name, for what it holds: `handle.stream` for a stream's handle, `member.parent` for the parent of a node that is a member expression, `pressed.key` for a key that was pressed.

The lint rule `claas.dev/no-repeated-name` (from [`@claas.dev/oxlint-plugin`](https://github.com/SantaClaas/claas.dev/tree/main/packages/oxlint-plugin)) checks both sides:

- **Where a property is declared,** in a type alias of an object type (or of an intersection or union of them), an interface or a class, it fails on a name that starts with the type's name as a whole camelCase word (`budget`, `budgetMinutes`, not `budgeted`) or ends with it (`weeklyBudget`).
- **Where a property is read** from a variable, it fails on the exact same name. Only the exact name, since the platform's own names often start with what they belong to (`document.documentElement`, `Array.isArray`), and those aren't ours to change.
- **It goes by shape,** so a name that repeats a type only through another alias, or a variable read through another one, passes. A name someone else chose at an edge, a format's or a library's, disables the rule on its line and says why.

**Properties that start with the same word belong together.** If an `Activity` had `budgetMinutes` and `budgetCreatedAt`, they'd be one `budget` with `minutes` and `createdAt`: the shared word is a thing of its own, and the type should say so, so it can be passed, compared and documented as one. The plan's day hours are `dayHours: { start, end }`, not `dayStart` and `dayEnd`, after the glossary's term. Sometimes the better fix is a name for what each property is instead: a row's origin has `counter` and `sender`, not `changedAt` and `changedBy`.

The lint rule `claas.dev/no-shared-prefix` (from [`@claas.dev/oxlint-plugin`](https://github.com/SantaClaas/claas.dev/tree/main/packages/oxlint-plugin)) fails on two or more properties of one object type, interface or class whose names start with the same camelCase word, split at a capital, a digit or an underscore as `function-starts-with-verb` splits a name: the word alone counts (`placed` beside `placedMinutes`), and so do numbered siblings (`control0` beside `control1`). A class's getter and setter are a property.

- **Only a noun groups, so names that start with something else pass.** A method, or a property whose type is a function, starts with a verb, and the verb groups nothing: the noun after it does, which `no-shared-noun` checks (see Repeated nouns point to a module above). A boolean starts with the auxiliary verb `is`, `has` or `can`, and a handler with the preposition `on`.
- **It goes by shape.** It sees the declared names, not object literals, which fill a type declared elsewhere, and not keys written as strings, which belong to a format at an edge. A name someone else chose, such as Drizzle's keys for the `changed_at` and `changed_by` columns, disables the rule on its line and says why.

### Storage keys

**Prefix every key in `localStorage` and `sessionStorage`** with `week-budget-planner.`, as in `week-budget-planner.color-scheme`. Storage is shared by everything on the same origin, and in development that's every app that ever ran on the same `localhost` port, so an unprefixed key like `theme` is bound to collide.

## Doc comments

**A doc comment is JSDoc (`/** … */`), on what's declared, and says what the name and the type don't:** what a value means, its unit and range, where it comes from, what the caller must make sure of, what happens at the edges. Editors show it wherever the name is used, and a `//` comment they don't.

- **Describe a parameter with `@param`,** and what comes back with `@returns`, where either needs more than its name and type: `@param time - The wall clock as a stamp's time: what to do with a clock out of range is decided where it's read.` A sentence about the parameters inside the description reads well only for one, and then the editor can't show it next to the argument being typed.
- **No types in braces.** TypeScript has the types, and a copy in a comment only goes stale: `@param stamp - …`, not `@param {Stamp} stamp - …`.
- **Not on every function.** One whose name and parameters say it all, such as `isHue(value)`, needs no comment, and a `@param` that repeats the name says nothing. The lint doesn't ask for `@param` on every parameter; it checks that a tag exists, and that a `@param` has a name and a description (`jsdoc/check-tag-names`, `jsdoc/require-param-description`).
- **The project's own tag** is `@mustUse` (see Results below).

## Branded types

**Give a value its own type when it means something of its own.** A branded type is a plain number or string at runtime, but TypeScript won't let a plain `number`, or a value of another brand, stand in for it. Make one with `Brand` from [`src/brand.ts`](../../src/brand.ts): `type Length = Brand<number, "Length">`. Two reasons call for one, often both at once:

- **The value has rules.** A block's length is a multiple of 15 from 15 to 1440. Once only its sanitizer can make a `Length`, every `Length` is valid, and code that takes one doesn't check again.
- **It could be mixed up with another value of the same plain type.** `updateName(userId: string, name: string)` accepts `updateName(newName, userId)` without complaint. At runtime it finds no such user and fails quietly, or at best returns an error. With `updateName(id: UserId, name: string)` the swap doesn't compile. Ids are the clearest case, since they're often passed next to other strings: an `ActivityId` can't stand in for a `BlockId` either. The same goes for numbers that share a unit but not a meaning, such as `DayMinute` and `WeekMinute`. Whether the other argument (`name` here) needs a brand too is a judgment call: brand it when it's easy to swap with something else, not by reflex.

How to use them:

- **Only the module that defines a brand creates one**, through its sanitizer, parser or constructor (such as `randomIds.createActivityId()`). Everywhere else, a value gets its brand by going through one of those. Inside the module, one private `brand()` helper holds the only type assertion, with a comment saying why (see Type assertions below).
- **A sanitizer never fails:** `sanitizeLength(value: number): Length` turns any number into the nearest valid value. Use it for data that was loaded and for results of arithmetic, which gives back a plain `number`.
- **A strict parser rejects instead:** `parseBudgetMinutes(minutes, mode)` returns a `Result`: the value or what's wrong with it (`"unreadable"`, `"too-small"`, `"too-large"`). Use it for what users type, so the form can tell them (see Results below).
- **A function that needs a valid value takes the brand**, not the plain type it's made from, and doesn't clamp, repair or reject its input itself. Whether to sanitize, parse strictly or tell the user is the caller's choice, made at the edge where the value comes in, since only the edge knows which fits: `findFirstFreeSlot` takes a `Length`, not a `number`. What a function's own arithmetic produces is still its own to check.
- **Name the brand for what the value means**, not for its unit alone: `DayMinute` and `WeekMinute` are both minutes, and keeping them apart is the point. Say in the type's comment where it starts and ends and what it's a multiple of.
- **A fixed set of values is a literal union**, not a brand: `Hue` and `Shape` come from the palette and the shape library.
- At the edges, the database checks the same rules again with `CHECK` constraints.

## Results

**What can fail returns a `Result`.** [`src/result.ts`](../../src/result.ts) defines `Result<Value, Problem>`: the value, or what went wrong, as a string literal (`"too-small"`, `"out-of-range"`) or an object that says so (`{ isOk: false, problems }`). The strict parsers, the activity form, reading a plan file and the database import return one. It's a plain union, so the caller tells the cases apart with a comparison and TypeScript narrows the rest. Prefer it to throwing when the caller can do something about the problem, such as telling the user what to fix; throw when it can't.

**The success of an action without a value is a word for what happened**, such as `"saved"`, `"imported"` or `"wiped"`, not `void`. With `void` in the return type, `noImplicitReturns` stops checking: falling off the end counts as success, so a branch that forgets to return its problem compiles. With a word, every path has to return one, the caller reads two outcomes, and a test asserts `toBe("saved")`.

**A throw is for what nobody planned for, or what the caller can only report.** An outcome the code expects and a caller acts on is a value: a file that isn't a plan, or a newer version of the app that saved the plan, comes back as `"invalid-file"` or `"newer-version"` through every layer, from the migrations through the calls between tabs to the stores. What stays a throw is a programming mistake, a full disk, a call lost when the leader tab went away: the caller can't do more than report it, and the planner's Retry snackbar does.

**A throw stops the code above it, which is what an unexpected error needs.** It unwinds through every caller up to the nearest `catch`, so nothing after the mistake runs on state nobody knows. That's Rust's split: `Result` for what's expected, a panic for a bug, since stopping is safer than going on with invalid data. Systems that must not do harm work the same way and fail into a safe state rather than guess. A JavaScript throw has fewer teeth than a panic, because any `catch` on the way can swallow it, so keep each `catch` to the one operation it was written for (see "One operation per `try`" in [`docs/guidelines/principles.md`](principles.md)) and let everything else reach the top. There the action that ran into it ends, the plan on screen stays as it was saved, and the error shows in the console.

**A stack trace tells where an error came from, at a cost a value doesn't have.** The runtime gathers it when the error is created, which takes time we haven't measured, but which a value never spends. For an expected outcome, the value says as much on its own: its name tells what happened (`"newer-version"`, `"invalid-file"`), the layer that returns it is in its type, and an object can carry the details, as the activity form's `{ isOk: false, problems }` does, with a message for each field that is wrong. Where one error does wrap another, `cause` keeps the layers, as `RemoteCallError` keeps the leader tab's error. So keep the trace for what's unexpected, where finding the line is the point.

**A library that can only signal by throwing gets one private error class**, thrown where the value enters the library and caught right where its call returns. Drizzle's sqlite-proxy callback can only give back rows or throw, so [`src/database/drizzle.ts`](../../src/database/drizzle.ts) throws `NewerVersionThroughDrizzle` for a `"newer-version"` answer, and `runOnDatabase` turns it back into the value around the queries; the class never leaves the module. Look along the error's `cause` chain, since a library may wrap the error on the way (Drizzle does, in `DrizzleQueryError`), and test the round trip through the real library.

**A `Result` must be used**, as in Rust, where `Result` is `#[must_use]`. A call whose `Result` is thrown away is a mistake: the value is lost, and so is the problem, which nobody hears about. `pnpm typecheck` runs [`scripts/check-must-use.ts`](../../scripts/check-must-use.ts) after `tsc`, and it fails on a call that's a statement of its own and gives back a `Result`, awaited or not. Where throwing it away is right, `void` in front of the call says so: `void parseDayCount(value)`.

**`@mustUse` marks a function whose value matters** although it isn't a `Result`, like Rust's `#[must_use]` on a function: a function that gives back the way to stop or undo what it started, such as an unsubscribe function. Put the tag in the JSDoc of the function, or of the method in its type. The same check fails where its value is thrown away.

**Promises are the lint's job.** `typescript/no-floating-promises` fails on a promise that's neither awaited, handled with `.catch` or a rejection handler, nor marked with `void`, and `no-misused-promises` on an `async` function passed where nothing waits for it. `void` on a promise doesn't handle its errors: use it only on a promise that can't fail, or that handles its own failure, and say which in a comment.

Everything else may be thrown away without `void`: `array.push()`, `map.set()` and Solid's setters give back a value nobody needs. TypeScript has no plugins and no rule for this, so the check asks its type checker through TypeScript's API (`typescript/sync`). Only our build depends on it, and its test pins down what it relies on, so a TypeScript update that changes the API fails there first.

## Discriminated unions

**A union of object shapes is told apart by a `type` field** holding a string literal, as in `{ type: "result"; id: string; result: unknown } | { type: "error"; id: string; error: unknown }`. It's the one name for it everywhere, not `kind` or `tag`, so every union reads the same. The messages between tabs use it (`"provider-ready"`, `"result"`, `"reload"`).

**No name is `kind`.** It says only that values differ, not how: a field that tells the shapes apart is `type`, and any other is named for what it means, like the overnight block's `half` below. The lint rule `claas.dev/no-kind` (from [`@claas.dev/oxlint-plugin`](https://github.com/SantaClaas/claas.dev/tree/main/packages/oxlint-plugin)) fails on every `kind` the code declares: a variable, a parameter, or a property of an object, a type or a class. Reading someone else's field, like the TypeScript API's `node.kind`, passes. `tag` isn't checked, since here it names real tags: a JSDoc tag, or an HTML element in Vite's API.

**A boolean property can tell two shapes apart instead**, as `isOk` does in the activity form's result: `{ isOk: true; value } | { isOk: false; problems }`. Where the question really is yes or no, a boolean says what it means and reads as one in a condition (`if (!result.isOk)`). It's a boolean like any other, so everything in [Booleans](#booleans) above applies: it's named as a question with `is`, and before choosing it, go through "Stored booleans are probably something else" there. If the union could ever grow a third case, or the boolean really stands for a state or a kind, it's a `type` instead. A two-state result passes: it's stored nowhere, and it can't grow a third state without becoming something other than a result. A field that only says which of several equal shapes a value is, like an overnight block's `"first"` or `"second"` part (its `half`), isn't a discriminator and keeps a name for what it means.

**Switch over `type`, with a case for every value.** The types a place ignores get cases of their own too, ending in `break` with a comment saying why, instead of a `default`. The lint's `typescript/switch-exhaustiveness-check` then reports every type a `switch` doesn't name, so a new message type can't be forgotten on one side, where a `default` would swallow it without a word. The broadcast service's two listeners in [`src/broadcast/service.ts`](../../src/broadcast/service.ts) work this way.

## Iterators

**Chain lazily with the iterator helpers, not with array methods.** `array.filter(…).map(…)` builds a whole new array at every step, only to throw it away at the next one. The iterator helpers (`map`, `filter`, `flatMap`, `take`, `drop`, `find`, `some`, `every`, `reduce`, `forEach` and `toArray` on `Iterator.prototype`, and `Iterator.from()`) do the same work lazily: each element goes through the whole chain before the next one starts, nothing is allocated in between, and `find`, `some`, `every` and `take` stop as soon as they have their answer. Older code and most examples use the array methods because the helpers are new (2025), not because they're better.

- **Start from an iterator:** `array.values()`, a `Map`'s or `Set`'s `values()`, `keys()` or `entries()`, `string.matchAll()`, a generator, or `Iterator.from()` for anything else iterable.
- **End with what the consumer needs:** a `for … of` loop, a terminal helper (`find`, `some`, `reduce`), `new Set(…)` or `new Map(…)` (they take an iterator directly), or `toArray()` only where an array is really needed.

```ts
// two arrays allocated and thrown away, just to fill a Set
const taken = new Set(plan.blocks.filter((block) => block.activityId === activity.id).map((block) => block.day));
// one pass, nothing in between
const taken = new Set(plan.blocks.values().filter((block) => block.activityId === activity.id).map((block) => block.day));
```

**Keep the array methods where the result has to be an array anyway.** A single `array.map(f)` allocates the one array it returns, the same as `values().map(f).toArray()`, so it stays as it is. Arrays are also right when the result is used more than once, indexed or measured (an iterator can be walked only once), when it's sorted (`toSorted()`), and where an API or the framework takes an array, such as Solid's `<For each>` or `JSON.stringify`.

**Compare sets with the Set methods**, not by spreading them into arrays or testing each item: `union`, `intersection`, `difference`, `symmetricDifference`, `isSubsetOf`, `isSupersetOf` and `isDisjointFrom` (2024). `afterIds.isSubsetOf(beforeIds)` says what `after.some((each) => !beforeIds.has(each.id))` makes the reader work out, and `new Set(first.keys()).union(second)` what `new Set([...first.keys(), ...second.keys()])` does with two arrays in between. A `Map` can be the argument, since it has `size`, `has()` and `keys()`. Browsers without them get core-js's polyfill, as with the iterator helpers below.

The lint rule `claas.dev/no-intermediate-array` (from [`@claas.dev/oxlint-plugin`](https://github.com/SantaClaas/claas.dev/tree/main/packages/oxlint-plugin)) fails on the clear cases: a chain of `map`, `filter` or `flatMap` handed straight to `new Set`, `new Map`, `Object.fromEntries` or `for … of`, two such steps in a row, an iterator materialized with `toArray()` or `[...rows.values()]` before such a chain or iterable consumer (chaining directly on the iterator instead), and a standalone iterator spread into an array of its own, `[...rows.values()]`, which `toArray()` says directly (its fix writes that). Its fix starts the chain from `values()` and ends it with `toArray()` where the result is still used as an array. Lint plugins don't see types, so it takes every chain that doesn't start from `values()`, `keys()`, `entries()`, `matchAll()` or `Iterator.from()` for an array; where that's wrong, such as a generator or a non-iterator `toArray()`, the fix doesn't compile, and the line disables the rule and says why. It also misses chains whose array is stored in a variable first, like `const ids = rows.map(…)` and then `new Set(ids)`: only types or following the variable could tell. If wrong guesses pile up, or those misses turn out to matter, it becomes a script that asks the type checker (see "Our own checks come in two kinds" above).

The types come from the `ES2025.Iterator` lib in the app's TypeScript config (the configs for code only Node runs, the build scripts and the tests, take all of `ESNext`, since Node is the one runtime there). Browsers without the helpers (Chrome before 122, Firefox before 131, Safari before 18.4) get core-js's polyfill before the app starts, from [`src/polyfill/index.ts`](../../src/polyfill/index.ts) (see [`docs/spec/browser-support.md`](../spec/browser-support.md)), so code can use them anywhere.

## Clean up with `using`

**A `try`/`finally` that releases a resource is a `using` declaration**, or `await using` when the cleanup is async. The resource is released when the scope ends, however it ends, in the reverse order of declaration, without a `try` around the code that uses it. TypeScript and the build lower the syntax for older browsers, and [`src/polyfill/disposal.ts`](../../src/polyfill/disposal.ts) adds the symbols and stacks where they're missing (see [`docs/spec/browser-support.md`](../spec/browser-support.md)).

- **Most APIs don't support it yet**, since it's new (2025). `DisposableStack` and `AsyncDisposableStack` bridge them: `adopt()` takes a resource and its cleanup function, and `defer()` takes a cleanup on its own. `checkImport` in [`src/database/client.ts`](../../src/database/client.ts) defers deleting the import copies, and `rebuildCopy` adopts the database connections.
- **When the same kind of resource is used in many places**, a small wrapper can make it disposable once, for example a `Proxy` that adds `[Symbol.dispose]` to a library's object and passes everything else through. Write one when a resource keeps coming back, not before (see "Compress when it starts to repeat" in [`docs/guidelines/principles.md`](principles.md)).
- **Work that commits at the end is a disposable too**, whose cleanup undoes it unless it committed. `startTransaction()` in [`src/database/connection.ts`](../../src/database/connection.ts) returns a transaction whose dispose rolls back unless `commit()` ran, and `startWriting()` in [`src/database/client.ts`](../../src/database/client.ts) aborts a file write unless it was committed. The work then reads as a plain sequence, and every error after the start, a programming mistake included, undoes it and still reaches the caller untouched.
- **A cleanup that has to run when an event ends a process started earlier** goes on a `DisposableStack` as the process starts, and the handler that ends it takes the stack with `using`: the week's drag controller and the drag from the Activities list collect their window listeners, the animation frame, the `data-dragging` cursor and the wavy bars this way, and their release handler starts with `using … = cleanup.move()`. Each step then runs however the release ends, even when another step, or the save, throws.
- **A `using` that's never read** is named with a leading `_` (`using _ending`), the one name TypeScript accepts for an unread declaration; the lint allows that underscore in `using` declarations only.
- Undoing a step that isn't a resource, like reopening the database after a failed import, stays a `catch` that cleans up and rethrows.

The lint rule `claas.dev/prefer-using` fails on every `finally`. Where one really is the clearest way to write it, disable the rule on that line and say why.

## Formatting and linting

**oxfmt formats, oxlint lints, and CI checks both.** Run `pnpm format` and `pnpm lint` before committing. The formatter keeps its defaults: 100 columns, double quotes, trailing commas. Markdown isn't formatted, so tables and long lines in the docs stay as written.

**A statement that opens a scope is followed by a blank line** when another statement comes after it in the same scope: an `if` with its `else`, a loop, a `try`, a `switch` or a bare block. The blank line shows where the scope ends and the code after it goes on. When the scope around it ends right after, no blank line is needed, since the closing `}` already shows that. Braces don't change it: an `if` without them opens a scope just as one with them does, so a one-line guard like `if (x === undefined) return;` gets a blank line too, and so does each of several `if`s in a row. oxfmt keeps a blank line but never adds one, so the local rule `claas.dev/blank-line-after-scope` (from [`@claas.dev/oxlint-plugin`](https://github.com/SantaClaas/claas.dev/tree/main/packages/oxlint-plugin)) fails where one is missing, and its fix adds it. The editor setups apply oxlint's fixes on save, and `pnpm oxlint --fix` applies them everywhere.

**Long numbers are grouped with `_`**, in threes from five digits (`10_000`, `3_600_000`) and hexadecimal in fours (`0x811c_9dc5`), so `10000` and `100000` can't be mistaken for each other. Four digits stay as they are (`1440`, `2026`): a separator there reads oddly, and many of them aren't quantities. `unicorn/numeric-separators-style` checks it and fixes it, and the Rust follows the same rule (see Lints and formatting in [`docs/guidelines/rust.md`](rust.md)).

**Time is Temporal, never `Date`.** Temporal keeps an instant, a date and a time of day apart, and its values don't change. The lint fails on `new Date()`, `Date.now()` and `Date` as a type (`no-restricted-globals`, `typescript/no-restricted-types`). To measure how long something takes, read `performance.now()` (see "One action, one `now`" in [`docs/guidelines/principles.md`](principles.md)).

**Both the linter and the compiler are strict.** The lint runs the correctness, suspicious, perf and pedantic categories as errors, with type-aware rules (floating promises, unsafe `any`, misused promises and the like), the `jsx-a11y` rules for the markup in JSX (alt text, labels, valid roles and ARIA states, keyboard access next to click handlers), and a few rules picked from the style and restriction categories. TypeScript runs with `strict` plus `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitReturns`, `noImplicitOverride`, `noPropertyAccessFromIndexSignature` and `noUncheckedSideEffectImports`, and no unused or unreachable code. Everything is checked: the app, the tests, the Vite plugins, the build scripts (TypeScript, run by Node directly) and the service worker (plain JavaScript, checked through JSDoc and [`tsconfig.worker.json`](../../tsconfig.worker.json)).

**Our own checks come in two kinds, and each rule says which and why.** TypeScript 7 has no plugins, and oxlint's type-aware rules are written in Go inside `oxlint-tsgolint`, so a check of our own is one of these:

- **A rule in [`@claas.dev/oxlint-plugin`](https://github.com/SantaClaas/claas.dev/tree/main/packages/oxlint-plugin)**, the default, shared with the author's other projects. It runs in the editor and on save, can fix what it finds, and is fast. But oxlint gives its JavaScript plugins no type information, so the rule sees only the shape of the code. That's enough where the shape says it all (`no-else`, `blank-line-after-scope`), and where a wrong guess can't go unnoticed, because the code its fix writes doesn't compile (`no-intermediate-array`).
- **A script that asks TypeScript's checker**, through TypeScript's API (`typescript/sync`, with the syntax tree in `typescript/ast`), like [`scripts/check-must-use.ts`](../../scripts/check-must-use.ts). It knows every type, so it doesn't guess. But it runs only with `pnpm typecheck` and in CI, fixes nothing unless it's written to, and TypeScript doesn't promise to keep the API as it is between releases, so its tests pin down what it relies on. Use it where the types decide and a wrong guess would pass silently: whether a value is a `Result` can't be seen from the shape.

A rule that goes by shape says in its doc comment where it can guess wrong. When it does more often than a disabled line now and then, or a case it misses turns out to matter, it moves to a script, and the rule's section here says so.

**Node runs our TypeScript as it is.** Everything Node runs is TypeScript run through Node's own type stripping, with no compile step and no loader of our own: the build scripts (`node scripts/build-iconset.ts`), the Vite and Vitest configs (loaded with `--configLoader native`), the oxlint and oxfmt configs, and the Playwright tests with their static server (`PW_DISABLE_TS_ESM=1` turns off Playwright's own loader, so Node loads the tests; `pnpm test:browser` and CI set it). The one exception is drizzle-kit, which always loads [`drizzle.config.ts`](../../drizzle.config.ts) and the schema through its own loader (jiti) and has no setting to use Node's; it only runs when generating a migration. Type stripping only removes types, so that code sticks to syntax that can simply be erased (`erasableSyntaxOnly`: no `enum`, `namespace` or parameter properties), marks type-only imports (`verbatimModuleSyntax`) and imports other files with their `.ts` extension (`allowImportingTsExtensions`). TypeScript checks the first two and the lint the third (`import/extensions`), so a file Node couldn't run fails before it runs. The app and its tests follow the same rules, although Vite and Vitest compile them, so every module stays as close as it can to one Node could run as it is. JSX is the one thing type stripping can't remove, so `.tsx` files will always need a compile step. The Node version is in [`.node-version`](../../.node-version), and CI uses the same file. Why: decision record [0006](../decisions/0006-node-type-stripping.md).

**An exception says why, and the tools check that it does.**

- To skip a lint rule on one line: `// oxlint-disable-next-line rule-name -- why it doesn't apply here`. The reason after `--` is required, at least 10 characters. The local rule `claas.dev/require-reason` (from [`@claas.dev/oxlint-plugin`](https://github.com/SantaClaas/claas.dev/tree/main/packages/oxlint-plugin)) fails the lint without one, and the lint also fails on a disable that no longer disables anything.
- To skip a type error: `// @ts-expect-error -- why`, also with a reason of 10 characters or more (`typescript/ban-ts-comment`). `@ts-ignore` and `@ts-nocheck` aren't allowed, since they stay quiet once the error is gone.
- To turn a rule off for a whole kind of file, do it in [`oxlint.config.ts`](../../oxlint.config.ts) with a comment saying why. A file-level `/* oxlint-disable rule -- why */` is for one file with one clear reason, like the stores whose methods are `async` without `await` on purpose.
- Prefer fixing the code. An exception is for when the rule is wrong about this line, not for when the fix is more work.

**Type assertions aren't allowed.** `as`, `<Type>value` and the non-null `!` are lint errors (`typescript/consistent-type-assertions` with `assertionStyle: "never"`, `typescript/no-non-null-assertion`). `as const` is fine, since it only narrows a literal. Instead:

- Check the value: a type guard (`isSqlValue`, `isRecord`), a sanitizer or parser for branded types, or a check that throws with a clear message.
- For a value that may be missing, handle the missing case (`?? fallback`, an early return, or a helper like the tests' `requireValue()` that throws).
- Where an assertion is truly needed, at the edge of a library whose types are wrong or missing, or in a brand module's `brand()` helper, disable the rule on that line with the reason, and cover what it relies on with a test (see Where rules are enforced). Each says why. Every brand module has one, in its `brand()` helper (an activity's and a block's id, the plan's time values, a day and a minute in it, an activity's name, a `datetime` value, a stamp and its time, an order key, a device's values, a change number); the others are at the edges of libraries: Drizzle's untyped `construct()` and its row type, the RPC proxy, and the service worker's `self`.
