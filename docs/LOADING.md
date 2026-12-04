# Loading priorities

What the page loads, in which order, and why. Every resource the app adds gets a place in one of the tiers below. Add it here when you add it, and check the build output (`pnpm build`) to confirm it landed where this file says.

Sizes are from `pnpm build` of the full stack on 2026-10-17. Brackets give the gzipped size where the build reports one.

## Principles

- **The first paint needs only the HTML, the stylesheet, the main script and the small font.** Nothing else may block it.
- **Large or optional code is a dynamic `import()`.** Vite gives each one its own chunk, so it's only downloaded when it's needed.
- **Polyfills load only after feature detection says they're needed**, and never in the initial bundle (see [`docs/spec/browser-support.md`](spec/browser-support.md)).
- **Assets go through Vite**, which gives them a content hash and the base path, so a changed file is never served stale from a cache. A hash only changes when the file's contents change. Only files that need a fixed URL live in [`public/`](../public/): the service worker and `_headers`.
- **Show something while the slow part loads.** Storage can take a while on a first visit, so the app shows "Opening your plan…" instead of waiting with a blank page.

## Tiers

| Tier | What | Size | How it's loaded | Why there |
| --- | --- | --- | --- | --- |
| 1. Blocking | [`index.html`](../index.html), with the inline theme script | 2.8 KB (1.2 KB) | The navigation | The theme script must run before the first paint, or the page flashes in the wrong theme. It's kept tiny and runs right after `<meta name="color-scheme">`. |
| 1. Blocking | The stylesheet (`index-*.css`) | 106 KB (26 KB) | `<link rel="stylesheet">` added by Vite | CSS blocks rendering by nature. It holds the `@font-face`, the tokens with every color at three contrast levels, the components and the 35 shapes as `shape()` values, imported from [`src/index.tsx`](../src/index.tsx). The shapes and the color levels are most of it, so watch its size as components are added. |
| 2. High | The main script (`index-*.js`) | 94 KB (27 KB) | `<script type="module">` | Renders the app. It includes Solid, the plan logic, the localStorage and memory stores, the example week and the icon sprite (3.9 KB gzipped), so icons render with the first frame. |
| 2. High | The shared `.json` file chunk (`json-file-*.js`) | 3.7 KB (1.7 KB) | `<link rel="modulepreload">` added by Vite | Used by the main script and the database chunk, so Vite splits it out and preloads it. |
| 2. High | Google Sans Flex, Latin, weights 400 to 700 | 36 KB | `<link rel="preload" as="font" crossorigin>` in [`index.html`](../index.html), `@font-face` in [`src/font/font.css`](../src/font/font.css) | Text is visible from the start. It shows in a fallback font with the same x-height (`font-size-adjust: from-font`) until this arrives, then swaps (`font-display: swap`). |
| 3. On demand | The database chunk (`database-*.js`), its worker (`worker-*.js`) and the Turso WebAssembly engine | 235 KB (57 KB), 171 KB, 11.6 MB (4.0 MB) | Dynamic `import("./database")` in [`src/storage/index.ts`](../src/storage/index.ts), only when the page is cross-origin isolated and OPFS and Web Locks exist | The biggest download by far, and only useful at the full storage level. Private windows and browsers without isolation never load it (see Progressive enhancement in [`docs/spec/persistence.md`](spec/persistence.md)). |
| 3. On demand | Migrations (`migration-*.js`, one per migration), Drizzle's migrator (`wasm-migrator-*.js`, `driver-core-*.js`) | 0.8 KB and 1.9 KB gzipped (the first and the stamps), 1.1 KB (gzipped) | Dynamic `import()` in [`src/database/migration.ts`](../src/database/migration.ts), only for migrations the database doesn't have yet | A database that's up to date loads none of them, so old migrations never cost a download (see Drizzle in [`docs/spec/persistence.md`](spec/persistence.md)). A new database or an upgrade loads what it needs. |
| 3. On demand | The transport: its worker (`worker-*.js`, the one that isn't the database's) and its iroh WebAssembly module (`transport_bg-*.wasm`) | 25 KB (7 KB), 2.9 MB (825 KB with Brotli) | `start()` in [`src/transport/index.ts`](../src/transport/index.ts) starts the worker, and the worker fetches the module on its first call, by its hash (`fetch` with `integrity`, see [`crates/transport/README.md`](../crates/transport/README.md)) | Only for a device that syncs, from the syncing chunk below: a normal start loads none of it, which [`e2e/transport.spec.ts`](../e2e/transport.spec.ts) checks. A build without Rust has no module, and nothing to load. |
| 3. On demand | Syncing (`syncing-*.js`): the engine, its link, joining, the device's keys and the wiring ([`src/syncing/index.ts`](../src/syncing/index.ts)) | 27 KB (8.6 KB) | Dynamic `import()` in [`src/App.tsx`](../src/App.tsx), only when the vault says this device syncs in a group | A device that doesn't sync never loads it. It starts the transport above. |
| 4. After the plan opened | The group check (`group-*.js`) | 1.2 KB (0.6 KB) | Dynamic `import()` in [`src/App.tsx`](../src/App.tsx), once the plan opened at the full level | Asks the vault whether this device syncs, which decides whether the syncing chunk loads. The first paint never waits for it. |
| 4. After the plan opened | The vault (`vault-*.js`), with the IndexedDB wrapper ([`src/device/vault.ts`](../src/device/vault.ts), [`src/indexed-database.ts`](../src/indexed-database.ts)) | 2.3 KB (1.0 KB) | With the group check above, and by dynamic `import()` where Delete all data empties it: in the database's wipe ([`src/database/client.ts`](../src/database/client.ts)), in a broken database's wipe ([`src/storage/index.ts`](../src/storage/index.ts)), in [`src/settings/YourData.tsx`](../src/settings/YourData.tsx) where there's no database, and from the syncing chunk, which empties it when this device is removed from its group | Small, and only read after the first paint. The device's keys ([`src/device/key.ts`](../src/device/key.ts)) aren't in it: they're in the syncing chunk, so a device that doesn't sync never loads the code that reads them. |
| Test builds only | The transport check (`transport-check.html`, `transport-check-*.js`) and the sync check (`sync-check.html`, `sync-check-*.js`) | 1.4 KB, 3.5 KB (1.5 KB); 2.0 KB, 14 KB (4.8 KB) | Their own pages, opened by their URLs | For testing the transport and the sync engine until the app can turn syncing on. Only the build's `transport-check` mode has them (`pnpm build:transport-check`, which `pnpm test:server` runs), not the app's build or the deployed site: two entries in one build share their common code as chunks of their own, which the app's page would then load at start. |
| 4. After load | Google Sans Flex with the optical size axis | 85 KB | `new FontFace(…)` in [`src/font/index.ts`](../src/font/index.ts), after the `load` event | Better letterforms at every size, but not worth delaying the first paint. Replaces the small copy when it arrives. |
| 5. Only when missing | `temporal-polyfill` | 59 KB (20 KB) | Dynamic `import()` in [`src/polyfill/index.ts`](../src/polyfill/index.ts) when `globalThis.Temporal` is missing, awaited before the app renders | The app's dates and times need it from the first frame, so in Safari and older Chrome and Firefox it delays the first render by one small download. Browsers with Temporal never fetch it. |
| 5. Only when missing | `@formatjs/intl-durationformat` | 76 KB (18 KB) | The same, when `Intl.DurationFormat` is missing | Lengths are formatted from the first frame. Only Chrome before 129 and Firefox before 136 need it. Loaded in parallel with Temporal's. |
| 5. Only when missing | core-js's iterator helpers (`core-js/es/iterator`) | 32 KB (11 KB) | The same, when `Iterator.prototype.toArray` is missing | The plan logic chains iterators from the first frame (see Iterators in [`docs/guidelines/typescript.md`](guidelines/typescript.md)). Only Chrome before 122, Firefox before 131 and Safari before 18.4 need it. Loaded in parallel with the others. |
| 5. Only when missing | core-js's Set methods (`core-js/es/set`) | 10 KB (3.8 KB), sharing core-js's helpers with the iterator helpers | The same, when `Set.prototype.union` is missing | The merge compares sets of ids with `union`, `isSubsetOf` and the rest. Only Chrome before 122, Firefox before 127 and Safari before 17 need it. |
| 5. Only when missing | core-js's `Promise.withResolvers` (`core-js/es/promise/with-resolvers`) | 0.5 KB (0.3 KB) | The same, when `Promise.withResolvers` is missing (Safari before 17.4) | The tab leader's waits for a provider and for each call's answer. |
| 5. Only when missing | core-js's `URL.parse` (`core-js/modules/web.url.parse`) | 1.3 KB (0.7 KB), sharing core-js's helpers with the others | The same, when `URL.parse` is missing (Chrome and Firefox before 126, Safari before 18) | The strict check reads a device's relay with it, which an import does too. |
| 5. Only when missing | core-js's disposal symbols and stacks ([`src/polyfill/disposal.ts`](../src/polyfill/disposal.ts)) | 18 KB (7 KB) | The same, when `AsyncDisposableStack` is missing (Safari today) | The import check releases its database copy with `await using` (see "Clean up with `using`" in [`docs/guidelines/principles.md`](guidelines/principles.md)). |
| 5. Only when missing | `@oddbird/popover-polyfill` | 11 KB (3.7 KB) | The same, when `"popover" in HTMLElement.prototype` is false (Safari before 17, Firefox before 125) | The snackbar shows itself as a popover from its first use, and so will the menus and the placing toolbar. |
| 5. Only when missing | `invokers-polyfill` | 5.3 KB (1.9 KB) | The same, when `"commandForElement" in HTMLButtonElement.prototype` is false (Chrome before 135, Firefox before 144, Safari before 26.2) | The Settings dialogs open from their buttons with `commandfor` and `command="show-modal"`. |
| 6. Background | The service worker (`service-worker.js`) | | Registered by the inline script in [`index.html`](../index.html), only when the page isn't cross-origin isolated | It adds the isolation headers GitHub Pages can't send. The app never waits for it. |

## What waits for what

Solid arrows are waits: the step can't start until the one before it is done. Dashed boxes load only on some visits.

```mermaid
flowchart TD
  html["index.html and the inline theme script"] --> css["Stylesheet"]
  html --> main["Main script"]
  html --> font["Google Sans Flex, small"]
  css --> paint(["First paint, in the theme's colors"])
  main --> polyfills["Polyfills, only when missing"]:::sometimes
  polyfills --> opening(["The app's first frame: Opening your plan…"])
  main --> opening
  font -. "swaps in when it arrives" .-> opening
  opening --> level{"Full level possible?"}
  level -->|yes| database["Database chunk, worker and engine"]:::sometimes
  database --> migrations["Pending migrations"]:::sometimes
  migrations --> plan(["The plan shows"])
  database --> plan
  level -->|no| plan
  main --> loaded(["load event"])
  font --> loaded
  loaded --> optical["Google Sans Flex with optical sizes"]
  classDef sometimes stroke-dasharray: 5 5
```

## A first visit on GitHub Pages

1. The HTML arrives. The theme script sets the color scheme, and the font preload starts.
2. The page isn't cross-origin isolated yet, so the inline script registers the service worker.
3. The stylesheet and the main script load. A browser without Temporal or `Intl.DurationFormat` fetches those polyfills first. Then the app shows "Opening your plan…". Without isolation it opens the limited storage level at first.
4. The service worker takes control, and the page reloads once, now isolated.
5. The app loads the database chunk, its worker and the WebAssembly engine, runs the migrations and shows the plan.
6. After the `load` event, the optical-size font replaces the small one.

On later visits the service worker is already in control, so the page is isolated from the first request. Every hashed file comes from the HTTP cache unless its contents changed.

## To watch

- **The WebAssembly engine is about 4 MB gzipped**, which makes it the slowest part of a first visit at the full level. Once the UI exists, measure whether starting its download earlier helps, for example a `modulepreload` of the database chunk when the page is already isolated.
- **The example week is in the main script** but is only needed on a first run. If the main script grows, it could become a dynamic import.
- **The stylesheet will grow** when the UI imports the tokens and the 35 shapes, which are 55 KB before compression. Measure it then, since everything in it blocks the first paint.
