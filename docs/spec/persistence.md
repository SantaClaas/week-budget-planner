---
paths:
  - "src/database/**"
  - "src/storage/**"
  - "drizzle/**"
  - "drizzle.config.ts"
  - "public/service-worker.js"
  - "public/_headers"
---

# Persistence

Why SQLite, flashcut's storage layer and Drizzle, and what else was weighed, is in decision records [0002](../decisions/0002-sqlite-in-the-browser.md) and [0003](../decisions/0003-drizzle-over-a-proxy.md); why GitHub Pages and a service worker, in [0005](../decisions/0005-github-pages-with-a-service-worker.md).

In the prototype, the plan lived in the claude.ai artifact database. That API exists only inside claude.ai artifacts and is **not** carried over. The real app stores everything in a **SQLite database inside the browser**, set up the same way as [flashcut](https://github.com/SantaClaas/flashcut), with **Drizzle** added on top. There is no backend.

## Database engine (same as flashcut)

- `@tursodatabase/database-wasm`, persisted in OPFS. Import it from `@tursodatabase/database-wasm/vite`.
- It needs `SharedArrayBuffer`, so the page must be cross-origin isolated (`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`) in dev, preview **and** production. Set the headers in [`vite.config.ts`](../../vite.config.ts) for `server` and `preview`, and keep [`public/_headers`](../../public/_headers) for hosts that read it. Production is GitHub Pages, which can't set headers, so a service worker adds them there (see Hosting).
- **Multiple tabs (already built in flashcut, reuse it):** OPFS allows one open database per origin. Flashcut's `src/db/client.ts` elects a leader with `navigator.locks.request(...)`. The tab holding the lock opens the database, runs migrations, and serves a `DbService` (`exec`/`run`/`get`/`all`/`exportFile`/`importFile`/`wipe`). `src/lib/broadcast-service.ts` exposes that service to the other tabs as a typed RPC proxy over BroadcastChannel. It handles request ids, provider discovery, retrying calls that were never sent when a tab gets promoted, and `CallLostError` for calls in flight when the leader changes. Copy both files with only renames (channel and lock names). Don't build a second mechanism.
- **Cross-tab updates:** after a write, broadcast a change event so other open tabs reload the plan (flashcut's `src/lib/broadcast.ts` pattern). A tab never receives its own broadcast.

How the tabs share the one database. Every tab runs the same typed Drizzle queries; only the leader has the database open:

```mermaid
flowchart LR
  subgraph follower["Every other tab"]
    followerDrizzle["Drizzle (sqlite-proxy)"] --> proxy["RPC proxy"]
  end
  subgraph leader["Leader tab: holds the Web Lock"]
    leaderDrizzle["Drizzle (sqlite-proxy)"] --> service["DatabaseService"]
    service --> engine["Turso SQLite"]
  end
  proxy <-->|"calls and results<br/>over BroadcastChannel"| service
  engine --> file[("Database file in OPFS")]
```

When the leader tab closes, its lock is released and another tab takes it over, opens the database and starts serving. Calls that were never sent go to the new leader; calls in flight fail with `CallLostError` (see Calls between tabs).

## Drizzle (new compared to flashcut)

- Use `drizzle-orm@1.0.0-rc.6` and `drizzle-kit@1.0.0-rc.6`, pinned exactly. The 1.0 line ships `drizzle-orm/tursodatabase/wasm` and a filesystem-free `drizzle-orm/tursodatabase/wasm-migrator`, and 0.45 doesn't have them. Check the installed package's types before relying on these details.
- **Schema** in [`src/database/schema.ts`](../../src/database/schema.ts). Migrations are **generated** with `drizzle-kit generate` into [`drizzle/`](../../drizzle/) and committed. Never hand-edit an applied migration.
- **Drizzle sits on top of flashcut's RPC; it doesn't replace it.** Follower tabs have no local database object, so the app's Drizzle instance uses `drizzle-orm/sqlite-proxy`. That driver has no database of its own. It builds the SQL, calls one of its async executors (`get`, `all` or `run`) with `(sql, params, rowMode)`, and maps the returned rows to typed results, decoding the values with Turso's codecs (`tursoDatabaseCodecs`). The executors just call the existing `dbService`, which runs the SQL locally on the leader and over BroadcastChannel everywhere else. So every tab uses the same typed queries.
  - **Row shape:** the proxy expects rows as arrays of values in column order (one row for `method === "get"`, a list otherwise). Flashcut's `DbService` returns rows as objects, so add a method that returns arrays, for example using Turso's raw statement mode if its API has one (check it), and verify against Drizzle's sqlite-proxy docs and types.
  - **Atomic writes:** `database.transaction()` over the proxy would send BEGIN, the statements and COMMIT as separate RPC calls, so another tab's query could land in between. Instead, pass Drizzle's `batch` executor (`drizzle({ get, all, run, batch }, config)`) and add a `QueryService.runBatch(statements)` that the leader runs inside one transaction (flashcut's `withTransaction`). Use `database.batch([...])` for every multi-statement user action.
- **Migrations are loaded only when a database needs them.** Each generated `migration.sql` becomes a chunk of its own (a lazy `import.meta.glob`). At open, one query reads the names of the applied migrations from Drizzle's `__drizzle_migrations` table. If none are pending, nothing else is loaded. Otherwise the leader loads the pending SQL files and Drizzle's migrator and passes only the pending migrations, since Drizzle runs every migration whose name isn't in its table yet. So migrations every database already has cost nothing but their name, however many there are. If the list grows long, new databases could later start from a baseline instead of replaying the full history.
- **Migrations run only on the leader**, on its real connection, before it starts serving, using the `wasm-migrator`, which takes the pending migrations' SQL as a `Record<string, string>` keyed by name. Drizzle tracks applied migrations in its own table. Don't mix that with flashcut's `PRAGMA user_version` scheme.
- **Tests** run in Node against `@tursodatabase/database` (the same async API), applying the same generated migrations and going through the same sqlite-proxy adapter the app uses (`createLocalQueryService` in [`src/database/connection.ts`](../../src/database/connection.ts)), so the proxy path is tested too. No browser is needed for repository tests.

## Suggested tables

Map the data model above roughly like this. Adjust it if Drizzle suggests better, but keep minutes as integers.

- `activities`: `id` text PK, `name`, `hue` int, `mode` text (`week`/`day`), `budget_minutes` int, `days` int, `shape` text, `order_key` text (list order), `is_deleted` int, `created_at` text, and a stamp beside each register (see [Storage](merge.md#storage) in [Merging changes](merge.md)).
- `blocks`: `id` text PK, `activity_id` text → activities, `day` int 0–6, `start` int, `length` int, `is_deleted` int, and their stamps. Deleting an activity marks it and its blocks deleted in one transaction; the rows stay, as deletion markers.
- `node`: a single row with this browser's `node_id`, its `clock`, the latest stamp it issued or merged, and its `counter`, the number of its latest write.
- `devices`: the group's device list (see [The device list](self-service.md#the-device-list) in [Self-service](self-service.md)), and `progress`, how far this device and each other have each other's changes. Every table of rows has `changed_at` and `changed_by`, the counter's value at its last change and the device it came from (see [What a device keeps for syncing](self-service.md#what-a-device-keeps-for-syncing)).
- Every column with rules has a `CHECK` constraint for them, generated by drizzle-kit from `check()` in the schema: id lengths, `name` length, the palette hues, `mode`, multiples of 15 and the ranges of `budget_minutes`, `days`, `day`, `start`, `length`, `day_start` and `day_end`. Turso enforces them.
- Every table is `STRICT`, so a column only takes values of its own type. drizzle-kit can't generate `STRICT` yet, so the generated SQL gets it by hand, in `drizzle/<timestamp>_<name>/migration.sql`, and a test fails if any table goes without it (for example after drizzle-kit rebuilds a table in a later migration). A `STRICT` table refuses a `CASE` in a `CHECK`, whose type it can't tell, so checks use `AND` and `OR` instead.
- `settings`: a single row with `day_start`, `day_end`, and `example_loaded_at` (text, ISO 8601, null when there is no example week), each with its stamp. The theme isn't stored here (see [Data model](data-model.md)).

The tables as built in [`src/database/schema.ts`](../../src/database/schema.ts):

```mermaid
erDiagram
  activities ||--o{ blocks : "has"
  activities {
    text id PK
    text name "1 to 60 characters"
    integer hue "a palette hue"
    text shape "a shape name"
    text mode "week or day"
    integer budget_minutes "multiple of 15"
    integer days "1 to 7"
    text order_key "list order"
    integer is_deleted "0 or 1"
    text created_at
    text name_stamp "and hue, shape, budget, order and existence stamps"
  }
  blocks {
    text id PK
    text activity_id FK "activities.id"
    integer day "0 Monday to 6 Sunday"
    integer start "minutes from midnight"
    integer length "15 to 1440"
    integer is_deleted "0 or 1"
    text time_stamp "and existence stamp"
    integer changed_at "the counter at its last change, as on every table of rows"
    text changed_by "the device it came from, null for this one's own"
  }
  settings {
    integer id PK "always 1"
    integer day_start "0 to 12"
    integer day_end "13 to 24"
    text example_loaded_at "null when there is no example week"
    text day_start_stamp "and day end and example week stamps"
  }
  node {
    integer id PK "always 1"
    text node_id "letters and digits"
    text clock "the latest stamp"
    integer counter "the number of the latest write"
  }
  devices {
    text id PK "the device's key, 64 hexadecimal digits"
    text relay "an http or https URL"
    text name "1 to 60 characters"
    text status "member, removed or temporary"
    text proof "null until the passkey guard"
    text identity_stamp "and name and membership stamps"
  }
  progress {
    text device_id PK "the other device's key"
    integer received "its counter up to which this one has its changes"
    integer delivered "this one's counter up to which it has them"
  }
```

## Writes and undo

- Write when an action is complete: block added, drag or resize finished, keyboard nudge, activity saved. Never write per pointermove. Make one transaction per user action.
- **At the full level a save goes through the rows** (see [Storage](merge.md#storage) in [Merging changes](merge.md)): it holds a Web Lock while it reads the rows and writes the change, stamps what the action changed, and applies only that to the rows, so a change another tab saved since stays. A removed activity or block isn't deleted: its row is marked deleted and stays as a deletion marker. The limited levels keep the plan as JSON, without stamps.
- Undo stays in memory, as in the prototype, and each tab undoes its own changes. A step records what one change did, not the whole plan before it: the activities and blocks it added, removed or changed, with their values before and after, and the day hours or example week it set ([`src/planner/undo.ts`](../../src/planner/undo.ts)). Undo applies the step backwards to the plan as it is now and writes the result in one transaction, so a change another tab saved since stays.
- When another tab saves a change, this tab shows it and keeps its undo steps. If that change touched something a step would undo (the block was moved again or deleted, the activity edited, the day hours set), or undoing it would bring back a block whose activity is gone, the step can't be undone: it goes without a change, and a snackbar says "Couldn't undo: that changed in another tab." Undoing half a step, or writing the old values over the other tab's change, could leave a plan neither tab made.
- The status in the top app bar says whether and where the last change is saved: "Saved in this browser", "Saving…", "Saved in limited storage" (see Progressive enhancement, which includes a database that won't open), or "Not saved" (no storage, or a tab that another tab's update left unable to save, see Tabs on different versions). It is a link to Settings › Your data, so every question about the data ("saved how safely?") lands where the answers and actions are: keeping the plan, a broken database, export.
- **Closing or reloading the tab while a change is saving asks first.** A change is written a moment after it's made, and a tab that closes before the write finishes loses it. So while a save runs, the app listens for `beforeunload`, and the browser asks whether to leave, in its own words. The listener is only there while a save runs, so closing at any other time doesn't ask, and the page isn't kept out of the back/forward cache, as some browsers do with a page that has one. A failed save doesn't ask, since it has stopped and the Retry snackbar keeps the change on screen, and neither does a tab that a newer version took over, so its reload isn't held up.
- **The status never shows whether the browser keeps the plan** (see Keeping the data). That's about the future, not the last change, and most browsers don't grant persistent storage to a new site, so it would be a warning for nearly everyone nearly all the time, and "Not saved" would stop standing out. Storage problems that change what happens to a change (limited storage, no storage) do show there. On a write error, show a snackbar that explains what failed, with Retry ("Couldn't save your last change. It's still on screen."), and keep the in-memory state.

## Export, import and reset (required)

Backup works like flashcut's (`src/lib/db-file.ts`, `src/lib/download.ts`, and `exportFile`/`importFile`/`wipe` in `src/db/client.ts`):

- **Export database:** downloads the raw SQLite file as `week-budget-planner-YYYY-MM-DD-HH-MM-SS.db` (`application/vnd.sqlite3`), named after the local date and time the export started, so a second export on the same day gets its own name instead of the browser adding " (1)", and the files sort by when they were made. The time's parts are separated by hyphens, since Windows allows no `:` in a file name. Settings describes the name rather than showing it ("Saves a .db file named with the date and time"), since a name with seconds in it would be out of date as soon as it showed. The leader runs `PRAGMA wal_checkpoint(TRUNCATE)`, briefly closes the database, reads the file bytes from OPFS, then reopens. Calls that arrive in the meantime queue behind the reopen. Export works from any tab.
- **Import database:** the user picks a `.db` file and confirms in a native `<dialog>` ("Replace your plan?") that names the file and how many activities and blocks it replaces, with a link to export first. The leader closes the database, deletes the stale `-wal`, writes the file and makes every tab reload. Run migrations on the imported file at open, so older exports still load.
- **An import never replaces the plan with something that can't be opened, and keeps no byte of the imported file's schema.** Before touching the database, the leader checks that the file starts with the SQLite header (the 16 bytes `SQLite format 3\0`), writes it to a separate copy in OPFS (a new name for each try, because the engine keeps a file it failed to open locked until the page reloads; the leader removes leftover copies when it opens the database), checks that it has applied migrations and runs any pending ones on the copy. It then creates a brand-new database in OPFS with this version's migrations and copies the rows from the copy into it with foreign keys on ([`src/database/import.ts`](../../src/database/import.ts)), so every row runs through the fresh schema's `STRICT`, `CHECK` and `FOREIGN KEY` constraints and the merge's strict check, while triggers, views, extra tables and altered tables from the imported file are never kept. It gives the rebuilt database's node a new id, the later of its clock and this browser's, and a counter above both, so two browsers that import the same file never stamp under one id. Every row then counts as this browser's latest change, and the file's sync progress, which was another device's, isn't copied (see [Export and import](merge.md#export-and-import) in [Merging changes](merge.md)). Only if all of that works does it replace the database with the rebuilt file. Otherwise the plan stays as it was, the temporary files are deleted, and the snackbar says: "This file isn't a Week Budget Planner database, so nothing was changed." A `.db` file whose stamps or node clock are more than a day ahead of this browser's clock is refused too, with its own message ("This file was saved with a clock in the future, so nothing was changed. Check your device's date and time."), since a slow device clock can hit that on a valid export. A `.json` file has to be a plan in the stored format, or the snackbar says: "This file isn't a Week Budget Planner plan, so nothing was changed."
```mermaid
sequenceDiagram
  actor User
  participant Tab
  participant Leader
  participant OPFS
  User->>Tab: picks a .db file and confirms
  Tab->>Leader: importFile(bytes)
  Leader->>Leader: starts with "SQLite format 3"?
  Leader->>OPFS: write a copy under a new name
  Leader->>OPFS: open the copy, check its migrations and migrate it
  Leader->>OPFS: create a fresh migrated database, copy and check the rows, give it a new node id
  alt every step worked
    Leader->>OPFS: replace the database with the rebuilt file
    Leader-->>Tab: every tab reloads
  else any step failed
    Leader->>OPFS: delete the temporary files
    Leader-->>Tab: invalid file, nothing changed
    Tab-->>User: snackbar: this file isn't a Week Budget Planner database
  end
```

- **A file from a newer version of the app is refused**, since this version can't know what the newer one changed. A `.db` file is newer when Drizzle's table lists a migration this version doesn't have; a `.json` file is newer when its `version` is above 2 (see [Data model](data-model.md)); version 1 is still read. Nothing is changed, and the snackbar makes it actionable: "This file is from a newer version of Week Budget Planner. Reload to update the app, then import it again." with the action "Reload".
- **A plan saved by a newer version** (the database lists a migration this version doesn't have, for example after another tab updated the app) is neither opened nor replaced by a fallback. The app shows a full-page state instead: "Your plan was saved by a newer version" with "Reload to update Week Budget Planner. Your plan is safe, and nothing was changed." and a filled "Reload" button. This works in every tab, including tabs that reach the database through the leader. The limited level does the same for a plan in `localStorage` whose `version` is above 2: the app never reads it as its own, since sanitizing it would drop what this version doesn't know, and never writes over it, also when another tab saved it there after this one loaded.
- **Delete all data:** confirm, delete the database files, then the device's keys for syncing (see [Keys](identity.md#keys) in [Identity, sign-in and groups](identity.md)), and reload every tab; the keys go before the reload, which would cut their deletion short, also when the database was broken. The device is new afterwards, as after clearing the browser's data. A delete that's refused or fails keeps the keys with the plan.
- **While the database is closed** for an export, an import or a delete, calls from every tab wait. After an export they continue on the reopened database. After an import or a delete they never run, because every tab reloads. Nothing may reopen the database in between. An export reopens the database even when reading the file failed.
- Deleting a file that doesn't exist is fine. Any other error deleting or writing a database file fails the action and is shown to the user. It is never ignored.
- **A database that can't be opened isn't hidden.** If the database file exists but fails to open, the app falls back to limited storage (see Progressive enhancement), and Settings › Your data says so in an error-colored notice: "The database in this browser couldn't be opened. So your plan is in limited storage for now. Import a backup, or delete all data to start over." with the buttons "Import backup" and "Delete all data" Delete all data then also deletes the database files. It marks them for deletion in `localStorage` (`week-budget-planner.remove-database`, holding the time it was asked for) and reloads every tab, and the next leader deletes them before it opens anything, since the engine keeps a file it failed to open locked.
- At the limited storage levels (see Progressive enhancement), export and import use a `.json` file of the plan instead. The full app also imports such a `.json` file, which is how a plan made in a private window moves over, so Import database's supporting text says so (see Settings in [Layout](layout.md)). A `.db` file picked at a limited level changes nothing, and the snackbar says: "This browser can only import a .json plan here, so nothing was changed."
- After an import or a delete, the tab reloads, so every part of the page starts from the new plan (a `.db` import and a delete at the full level reload every tab).
- These live on the Settings page (see [Layout](layout.md)), which says that the data lives only in this browser and that export is the backup.

## Keeping the data

Browsers may delete a site's storage when space runs low, unless the site has persistent storage. Safari also deletes storage written by script after 7 days without a visit, unless the site was added to the home screen.

The app asks the user before it asks the browser (see Browser permissions in [Security](security.md)):

- **Ask only once the user has made something worth keeping:** after the first saved change to their own plan (not the first-run save, and not while the example week is shown). Before that it would be noise about an app they haven't learned yet.
- **The ask is a card**, not a snackbar, at the top of the Activities pane (on phones, the Activities screen), in the same place and style as the example-week card: "**Your browser may delete your plan** if it runs low on space. Ask it to keep your plan?" with the buttons "Not now" and "Keep it". It stays until answered, without covering the week or holding up other snackbars, since only one snackbar shows at a time and "Deleted Gym and its 3 blocks · Undo" must never wait. The two cards never show together, because this one only appears once the example week is gone. Show it only if `navigator.storage.persisted()` is false.
- Only "Keep it" calls `navigator.storage.persist()`. Chrome and Safari then decide on their own, and Firefox shows its prompt, which now follows a reason the user just read and a choice they made.
- After "Keep it", the card goes away and a snackbar reports the browser's answer: "This browser will keep your plan.", or "This browser didn't agree to keep your plan. Export now and then to keep a copy." with the action "Export".
- "Not now" stores the time in `localStorage` (`week-budget-planner.keep-plan-dismissed-at`), and the card doesn't come back. "Keep it" stores it too, since a browser can say no without the permission ever reading `denied` (Chrome does), and the card would otherwise ask again on every visit. Settings still offers it.
- In practice the card shows while all of these hold: the plan is the user's own (`exampleLoadedAt` is null) and has activities, the storage level isn't "none", `persisted()` is false and the permission isn't `denied`, and the card wasn't answered. That covers "after the first saved change": a plan of their own with activities only exists once they saved one (adding an activity, or "Keep these").
- Settings › Your data shows the state from `navigator.storage.persisted()` as its first row, "Keeping your plan", with a shield icon (`verified_user`, `gpp_maybe` or `gpp_bad`). Persisted: "This browser keeps your plan until you delete it." Not persisted: "This browser may delete your plan when it runs low on space. Export now and then to keep a copy." with a "Keep my plan" button that calls `persist()`. If the browser said no (`navigator.permissions.query({ name: "persistent-storage" })` is `denied`), say so instead of offering the button again: "This browser didn't agree to keep your plan. Export now and then to keep a copy."

The design canvas has every state above on its "Your data" board, and the Settings boards show the row in place.

## Calls between tabs

A leader can stop answering without letting go of the lock, for example when the browser freezes a background tab. So while a tab has calls open, it asks every half second whether the leader is still there, and gives up after 10 seconds without any answer. The leader starts answering as soon as it holds the lock, even while its database is still loading, so a slow first download doesn't count as silence. After the time limit the call fails like any failed write ("Couldn't save your last change. It's still on screen."), or, while opening, the app falls back to limited storage. A call that timed out may still have been applied by the leader, so it isn't retried on its own.

```mermaid
sequenceDiagram
  participant Tab
  participant Leader as Leader tab
  Tab->>Leader: a call
  loop every half second while a call is open
    Tab->>Leader: still there?
    Leader-->>Tab: here
  end
  Leader-->>Tab: the result
  Note over Leader: the browser freezes the tab, which keeps the lock
  Tab->>Leader: a call
  Tab-xLeader: still there? (no answer)
  Note over Tab: after 10 seconds without any answer
  Tab->>Tab: the call fails, and isn't retried, since the leader may have applied it
```

## Tabs on different versions

After an update, a tab that was already open keeps running the old version while a new tab runs the new one, and both share the plan. Each thing they share carries a version of its own, so a tab can tell when the other side is newer than it:

- **The database** has Drizzle's list of applied migrations: a tab that finds one it doesn't know shows "Your plan was saved by a newer version" (see Export, import and reset).
- **The plan in `localStorage`** has its `version`: a tab never reads a newer plan as its own and never writes over it.
- **The messages between tabs** carry `protocolVersion` ([`src/broadcast/protocol/index.ts`](../../src/broadcast/protocol/index.ts)), next to `scope` and `type`. A tab never interprets a message of another protocol version: it ignores it, so it can't misread a shape it doesn't know.

**The protocol version is bumped by hand**, like an IndexedDB version, for a change an older tab can't read, and not with every release, since most releases don't change the messages. Each released version's messages are frozen in a file of their own ([`src/broadcast/protocol/version-1.ts`](../../src/broadcast/protocol/version-1.ts)), which never changes again. A test compares the current messages with the frozen ones of the version they claim to be, in the spirit of Rust's cargo-semver-checks: each side has to be able to read what the other sends, so an added optional field passes, while a renamed or retyped field, a removed message or a new message an older tab can't read fails `pnpm typecheck`. A breaking change then means bumping the version and freezing its messages next to the old ones, which the same test asks for.

**Every version keeps `protocolVersion` and `scope` in the envelope**, so any tab can read them in a message of any version, and that's how an outdated tab finds out:

- **A tab that receives a message of a newer protocol version is outdated.** It steps down: as the leader it stops serving, folds the WAL into the database file, closes it and releases the Web Lock; still waiting for the lock, it leaves the queue. From then on it refuses every call, and the app shows "Your plan was saved by a newer version". So only the newer tab can become the leader, open the database and run its migrations, and no older tab takes over after it.
- **A leader that receives a message of an older protocol version** answers with its own announcement. The older tab can't read anything else from it, but the version in the envelope tells it that it's outdated, so it steps down in turn, instead of waiting for a leader that never answers.
- **A tab that was waiting for the old leader** has its open calls refused right away, instead of after the 10 seconds of silence.

```mermaid
sequenceDiagram
  participant Old as Old leader (version 1)
  participant Follower as Other old tab (version 1)
  participant New as New tab (version 2)
  New->>Old: who serves the database? (version 2)
  New->>Follower: the same message
  Note over Old: a newer version runs
  Old->>Old: stop serving, close the database
  Old-->>New: releases the Web Lock
  Note over Follower: a newer version runs
  Follower->>Follower: leave the lock queue, refuse calls
  New->>New: takes the lock, opens and migrates the database
  Note over Old,Follower: both show the newer version page
```

**What the user sees in an outdated tab** depends on whether they can see it:

- **A hidden tab** (`document.visibilityState` is `"hidden"`) reloads by itself at once, and so does a visible one as soon as it's hidden. The reload loads the new version, so the user comes back to a tab that saves again. A visible tab never reloads by itself, not even after a while without input: someone reading the week, or listening to it with a screen reader, gives none, and a reload would lose their scroll position, selection and reading position. The platform's Idle Detection API isn't used: it's only in Chromium and needs a permission prompt.
- **A visible tab** shows a snackbar that stays until Reload: "Week Budget Planner was updated in another tab. This tab can't save until it reloads." with the action "Reload". It doesn't take focus or cover the page, so a drag in progress goes on. It replaces any other snackbar, and no other replaces it, since any other would be about a change that can't be kept.
- **The plan turns read-only.** The week and the activities stay visible and every control stays focusable, but changes are disabled (`aria-disabled`), so nothing looks saved that isn't. A drag that was in progress when the update arrived finishes on screen, isn't saved, and the block goes back to where it was saved. A change whose save found the newer version goes back too, and placing stops and open forms close. Controls that only read stay as they are: export, the Appearance settings, moving the focused empty slot.
- **The save status reads "Not saved"**, and Settings › Your data explains it in a notice in the secondary container color: "**Week Budget Planner was updated in another tab.** This tab can't save until it reloads. Everything saved so far is safe." with a Reload button. So the snackbar isn't the only way to reload, as Material asks of snackbars.

The full-page "Your plan was saved by a newer version" stays for a tab that finds a newer plan when it starts. The design canvas's "Your data" board shows the snackbar and the notice.

## Hosting on GitHub Pages

- The app is a static site on GitHub Pages, deployed by [`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml) (pnpm install, test, build, then the Pages actions) on every push to `main`. The repository's Pages source must be set to GitHub Actions. It is served from the project path (`/week-budget-planner/`), so set Vite's `base` to it and resolve every URL (the iconset, fonts, the service worker and its scope) against the base.
- **Cross-origin isolation by service worker:** GitHub Pages can't send the COOP and COEP headers, so the app's own service worker ([`public/service-worker.js`](../../public/service-worker.js), served as `service-worker.js` at the base) adds them. On every fetch it handles, it returns the response with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` added (and `Cross-Origin-Resource-Policy: same-origin` on same-origin responses). This is the technique of [coi-serviceworker](https://github.com/gzuidhof/coi-serviceworker), written as part of our own worker rather than copied in, because a page has one service worker per scope and the later PWA step will extend this same worker.
- **Startup:** a small inline script in [`index.html`](../../index.html) runs before the app. If `crossOriginIsolated` is false and service workers are available, it registers the worker and, once the worker controls the page, reloads once. A `sessionStorage` flag prevents a reload loop when isolation still fails. The app itself never waits on this: it starts with what it gets (see Progressive enhancement).

  ```mermaid
  sequenceDiagram
    participant Page as index.html
    participant Worker as service-worker.js
    participant Pages as GitHub Pages
    Page->>Page: crossOriginIsolated?
    alt not isolated, and service workers available
      Page->>Worker: register
      Worker-->>Page: controls the page
      Page->>Page: reload once (a sessionStorage flag stops a loop)
      Page->>Worker: fetch the page and its files
      Worker->>Pages: fetch
      Pages-->>Worker: response
      Worker-->>Page: the response with COOP and COEP added
      Page->>Page: crossOriginIsolated is true: the full level can start
    else isolated already, or no service worker
      Page->>Page: start the app with what it has
    end
  ```
- **Deep paths:** GitHub Pages has no rewrites, so a reload of `/week-budget-planner/activities` (see Pages and URLs in [Layout](layout.md)) would get its 404 page. The build copies `index.html` to `404.html`, which Pages serves for every path it doesn't have, so the app starts on any of its paths and shows the page for it. The response's status stays 404; browsers render it all the same, and the page doesn't need to be found by search engines. Every URL the page itself loads is absolute, from the base (the module script, the font preload, the service worker), never relative to the page's path, so it resolves the same on every path.
- **No cross-origin files:** with `require-corp`, cross-origin files would need CORS or CORP. Self-host everything instead, including Google Sans Flex (SIL Open Font License) as `woff2` under `public/fonts/`, so isolation never breaks a font or an icon.

## Progressive enhancement

The app must still work, to a degree, where storage or isolation is restricted, for example in a private window, with service workers blocked, or in an older browser. Detect what is available at startup and use the best level, without blocking the UI. The planner itself (activities, blocks, budgets, dragging, undo) works the same at every level; only saving differs.

1. **Full:** cross-origin isolated, OPFS and Web Locks available. SQLite database, cross-tab updates, export and import of the `.db` file. Status: "Saved in this browser".
2. **Limited storage:** no isolation (no `SharedArrayBuffer`) or no OPFS, but `localStorage` works. The plan lives in memory and is saved after each change as JSON in `localStorage`, in the stored format of [`examples/example-week.json`](../../examples/example-week.json), sanitized on load. Other tabs pick up changes through the `storage` event (last write wins). Export and import use a `.json` file of the plan instead of `.db`. Status: "Saved in limited storage". Settings › Your data explains: "This browser blocked the full database here, for example in a private window. Your plan is kept in simpler storage that the browser may clear, for example when the window closes. Export to keep a copy."
3. **No storage:** `localStorage` is missing or throws. The plan lives in memory only. Status: "Not saved", plus a one-time banner: "This browser doesn't allow saving here. Your changes are lost when you close this tab. Export to keep them." It's a card in the error container color at the top of the Activities list, where the other prompts are (see Design), with "Dismiss" and "Export", and once dismissed it stays away in that tab: with no storage, there's nowhere to remember it longer. Export and import of `.json` still work.
4. **No JavaScript:** a `<noscript>` message that the planner needs JavaScript.

The app picks the level when it opens the store ([`src/storage/index.ts`](../../src/storage/index.ts)):

```mermaid
flowchart TD
  start(["The app starts"]) --> usable{"Cross-origin isolated, with OPFS,<br/>Web Locks and BroadcastChannel?"}
  usable -->|yes| open["Open the database"]
  open -->|opens| full["Full: SQLite in OPFS"]
  open -->|"saved by a newer version"| newer["Full page: Your plan was saved by a newer version"]
  open -->|"fails, no database file"| writable
  open -->|"fails, the file exists"| broken["The next level down, and Settings says<br/>the database couldn't be opened"]
  broken --> writable
  usable -->|no| writable{"Can localStorage be written?"}
  writable -->|yes| limited["Limited: JSON in localStorage"]
  writable -->|no| none["None: memory only"]
```

Moving up a level later (for example the same browser outside a private window) starts from that level's own storage. Importing a `.json` export into the full app works too, so a plan made in a private window can be carried over.

## Also keep

- Sanitize values read from the database, especially after an import.
- "Load an example week" from [`examples/example-week.json`](../../examples/example-week.json) (bundle it), with `exampleLoadedAt` set to the time it was loaded. Offer it in the empty state. "Keep these" and "Start empty" set it back to null.
