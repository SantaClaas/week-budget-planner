import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { connect } from "@tursodatabase/database";
import { expect, test, type Page } from "@playwright/test";

import {
  ISOLATED_URL,
  countKeys,
  delaySaves,
  expectSaved,
  expectStatus,
  exportDatabase,
  importFile,
  keepKey,
  readDescription,
  removeFirstBlock,
  encodeText,
  tryLoading,
} from "./app.ts";

// The paths where a failure costs the user their plan: storing it, sharing it between tabs,
// exporting and importing it, and what happens to a database that can't be opened.

/** Writes the database file before the app opens it, from a same-origin page that doesn't run the app. */
async function writeDatabaseFile(page: Page, bytes: readonly number[]): Promise<void> {
  await page.goto(`${ISOLATED_URL}service-worker.js`);
  await page.evaluate(
    async (content) => {
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle("week-budget-planner.db", { create: true });
      const writable = await handle.createWritable();
      await writable.write(new Uint8Array(content));
      await writable.close();
    },
    [...bytes],
  );
}

function readDatabaseFileSize(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const file = await (await root.getFileHandle("week-budget-planner.db")).getFile();
    return file.size;
  });
}

/** Posts a newer tab's first message, as it asks who serves the database. */
async function postNewerTabQuery(page: Page): Promise<void> {
  await page.evaluate(() => {
    const channel = new BroadcastChannel("week-budget-planner-database");
    channel.postMessage({ protocolVersion: 2, scope: "database", type: "provider-query" });
    channel.close();
  });
}

/** Makes the page hidden, as when the user switches to another tab. */
async function hide(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

test("keeps the plan across a reload and shares changes between tabs", async ({
  page,
  context,
}) => {
  await page.goto(ISOLATED_URL);
  await expectStatus(page, "full");
  await page.reload();
  await expectStatus(page, "full");

  const other = await context.newPage();
  await other.goto(ISOLATED_URL);
  await expectStatus(other, "full");
  await removeFirstBlock(other);
  await expectStatus(page, "full", "5 activities · 7 blocks");
});

/** Closes the tab, expects the browser to ask first, and stays, so the save can finish. */
async function expectAskedBeforeClosing(page: Page): Promise<void> {
  const asked = page.waitForEvent("dialog");
  await page.close({ runBeforeUnload: true });
  const dialog = await asked;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
}

/** Closes the tab and expects it to go without asking. */
async function expectClosedWithoutAsking(page: Page): Promise<void> {
  page.on("dialog", () => {
    throw new Error("The tab asked before closing with nothing left to save.");
  });
  const closed = page.waitForEvent("close");
  await page.close({ runBeforeUnload: true });
  await closed;
}

/** Removes Gym's Monday block with the keys, which starts a save. */
async function removeGymWithKeys(page: Page): Promise<void> {
  await page
    .getByRole("region", { name: "Week" })
    .getByRole("button", { name: /^Gym, Monday/u })
    .focus();
  await page.keyboard.press("Delete");
  await expect(page.getByRole("link", { name: "Saving…" })).toBeVisible();
}

test("asks before the tab closes while a change is still saving, and not once it's saved", async ({
  page,
}) => {
  await page.goto(ISOLATED_URL);
  await expectStatus(page, "full");
  // So the tab can close while a save runs.
  await delaySaves(page, 2000);
  await removeGymWithKeys(page);

  await expectAskedBeforeClosing(page);
  await expectSaved(page);
  await expectClosedWithoutAsking(page);
});

test("asks before a tab that isn't the leader closes while its change is saving", async ({
  page,
  context,
}) => {
  // The first tab takes the lock and holds the database, so the second one saves through it.
  await page.goto(ISOLATED_URL);
  await expectStatus(page, "full");
  const other = await context.newPage();
  await other.goto(ISOLATED_URL);
  await expectStatus(other, "full");
  await delaySaves(other, 2000);
  await removeGymWithKeys(other);
  // Nothing has reached the database yet.
  await expectStatus(page, "full", "5 activities · 8 blocks");

  await expectAskedBeforeClosing(other);
  await expectSaved(other);
  // The change went through the leader, which shows it.
  await expectStatus(page, "full", "5 activities · 7 blocks");
  await expectClosedWithoutAsking(other);
});

test("undoes its own change after another tab's, and keeps the other tab's", async ({
  page,
  context,
}) => {
  await page.goto(ISOLATED_URL);
  await expectStatus(page, "full");
  const other = await context.newPage();
  await other.goto(ISOLATED_URL);
  await expectStatus(other, "full");

  const gym = page
    .getByRole("region", { name: "Week" })
    .getByRole("button", { name: /^Gym, Monday/u });
  await gym.focus();
  await page.keyboard.press("Delete");
  await expectStatus(other, "full", "5 activities · 7 blocks");
  // The other tab removes another block, after this tab's change.
  await removeFirstBlock(other);
  await expectStatus(page, "full", "5 activities · 6 blocks");

  // Undo brings this tab's block back, and the other tab's change stays.
  await page.keyboard.press("Control+z");
  await expect(gym).toBeAttached();
  await expectStatus(page, "full", "5 activities · 7 blocks");
  await expectStatus(other, "full", "5 activities · 7 blocks");
  await expectSaved(page);
  await other.reload();
  await expectStatus(other, "full", "5 activities · 7 blocks");
});

test("exports the database and imports it again", async ({ page }) => {
  await page.goto(ISOLATED_URL);
  await expectStatus(page, "full");
  const exported = await exportDatabase(page);
  expect(exported.name).toMatch(/^week-budget-planner-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.db$/u);
  expect(new TextDecoder().decode(new Uint8Array(exported.bytes.slice(0, 15)))).toBe(
    "SQLite format 3",
  );

  await removeFirstBlock(page);
  await page.reload();
  await expectStatus(page, "full", "5 activities · 7 blocks");
  expect(await importFile(page, "backup.db", exported.bytes)).toBe("imported");
  await expectStatus(page, "full");
});

test("refuses files it can't import and keeps the plan", async ({ page }) => {
  await page.goto(ISOLATED_URL);
  await expectStatus(page, "full");
  expect(await importFile(page, "notes.db", encodeText("not a database"))).toBe("invalid-file");
  // Has the SQLite header, but nothing a database can open after it.
  expect(
    await importFile(page, "fake.db", encodeText(`SQLite format 3\0${"x".repeat(5000)}`)),
  ).toBe("invalid-file");
  expect(
    await importFile(page, "notes.json", encodeText('{"name": "notes"}'), "application/json"),
  ).toBe("invalid-file");
  await page.reload();
  await expectStatus(page, "full");
});

test.describe("a newer version of the app", () => {
  /** The reload prompt in a tab that a tab on a newer version took over from. */
  const OUTDATED_MESSAGE =
    "Week Budget Planner was updated in another tab. This tab can't save until it reloads.";
  let newerDatabase: number[] = [];

  // oxlint-disable-next-line no-empty-pattern -- Playwright reads this pattern to know which fixtures to set up, and this hook needs none.
  test.beforeAll(async ({}, testInfo) => {
    // A database whose migration table lists a migration this version doesn't have.
    await mkdir(testInfo.outputDir, { recursive: true });
    const path = join(testInfo.outputDir, "newer.db");
    const database = await connect(path);
    await database.exec(
      "CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric, name text, applied_at TEXT)",
    );
    await database.exec(
      "INSERT INTO __drizzle_migrations (hash, created_at, name) VALUES ('', 0, '29991231000000_future')",
    );
    await database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    await database.close();
    newerDatabase = [...(await readFile(path))];
  });

  test("refuses its files and keeps the plan", async ({ page }) => {
    await page.goto(ISOLATED_URL);
    await expectStatus(page, "full");
    expect(await importFile(page, "newer.db", newerDatabase)).toBe("newer-version");
    expect(
      await importFile(page, "newer.json", encodeText('{"version": 3}'), "application/json"),
    ).toBe("newer-version");
    await page.reload();
    await expectStatus(page, "full");
  });

  test("leaves a plan it saved alone, in every tab", async ({ page, context }) => {
    await writeDatabaseFile(page, newerDatabase);
    await page.goto(ISOLATED_URL);
    await expect(page.getByTestId("newer-version")).toContainText("saved by a newer version");
    const other = await context.newPage();
    await other.goto(ISOLATED_URL);
    await expect(other.getByTestId("newer-version")).toContainText("saved by a newer version");
    expect(await readDatabaseFileSize(page)).toBe(newerDatabase.length);
  });

  test("steps down for a tab on a newer protocol version, in every tab", async ({
    page,
    context,
  }) => {
    await page.goto(ISOLATED_URL);
    await expectStatus(page, "full");
    const other = await context.newPage();
    await other.goto(ISOLATED_URL);
    await expectStatus(other, "full");
    await postNewerTabQuery(page);
    for (const tab of [page, other]) {
      // What a screen reader announces, and the snackbar's action on screen.
      await expect(tab.getByRole("status")).toHaveText(OUTDATED_MESSAGE);
      await expect(tab.getByRole("button", { name: "Reload" })).toBeVisible();
    }

    // The leader let go of the lock and the other tab left the queue, so only the newer tab can
    // take it, open the database and migrate it.
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const { held = [], pending = [] } = await navigator.locks.query();
          return [...held, ...pending].map((lock) => lock.name);
        }),
      )
      .not.toContain("week-budget-planner-database-leader");
    // A tab opened now stands in for the newer one: it takes the lock and opens the database the
    // old leader closed.
    const newer = await context.newPage();
    await newer.goto(ISOLATED_URL);
    await expectStatus(newer, "full");
  });

  test("reloads a hidden tab at once when a newer one takes over", async ({ page }) => {
    await page.goto(ISOLATED_URL);
    await expectStatus(page, "full");
    await hide(page);
    const reloaded = page.waitForEvent("load");
    await postNewerTabQuery(page);
    await reloaded;
    await expectStatus(page, "full");
  });

  test("leaves the plan to read, but changes nothing, in a tab it took over", async ({ page }) => {
    await page.goto(ISOLATED_URL);
    await expectStatus(page, "full");
    await page.getByRole("button", { name: "Gym", exact: true }).click();
    await postNewerTabQuery(page);
    await expect(page.getByRole("status")).toHaveText(OUTDATED_MESSAGE);
    // Placing stopped, and every control that would change the plan says it's disabled.
    await expect(page.getByRole("region", { name: /^Placing Gym/u })).toBeHidden();
    const block = page.getByRole("button", { name: /^Statistics lecture, Monday 10:00/u });
    await expect(block).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByRole("button", { name: "Gym", exact: true })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await expect(page.getByRole("button", { name: "Clear week" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    // Still focusable, so it can be read, but the keys don't move it.
    await block.focus();
    await page.keyboard.press("ArrowDown");
    await expect(block).toHaveAccessibleName(/^Statistics lecture, Monday 10:00( AM)? to 11:30/u);
    // Nor does a click on an empty slot open Add block.
    const emptySlot = page.getByRole("button", { name: /^Empty slot/u });
    await emptySlot.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("region", { name: /^Add block/u })).toBeHidden();
    // Playwright won't click a button that says it's disabled, so the keyboard presses it.
    await page.getByRole("button", { name: "Clear week" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".block-button")).toHaveCount(8);
  });

  test("asks a visible tab to reload, and reloads it once it's hidden", async ({ page }) => {
    await page.goto(ISOLATED_URL);
    await expectStatus(page, "full");
    await postNewerTabQuery(page);
    await expect(page.getByRole("status")).toHaveText(OUTDATED_MESSAGE);
    await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
    expect(await readDescription(page, "Reload")).toBe(OUTDATED_MESSAGE);
    // Settings › Your data says so too, so the snackbar isn't the only way to reload.
    await page.getByRole("link", { name: "Settings" }).click();
    await expect(
      page.getByRole("region", { name: "Week Budget Planner was updated in another tab." }),
    ).toBeVisible();
    const reloaded = page.waitForEvent("load");
    await hide(page);
    await reloaded;
    await expectStatus(page, "full");
  });
});

test("reports a database that won't open, and deleting it starts over", async ({ page }) => {
  await writeDatabaseFile(page, encodeText("garbage that is not a database"));
  await page.goto(ISOLATED_URL);
  await expectStatus(page, "limited");
  await keepKey(page);
  expect(await page.evaluate(() => window.weekBudgetPlanner?.store.fallbackReason)).toBe(
    "database-broken",
  );

  await page.goto(`${ISOLATED_URL}settings`);
  const notice = page.getByRole("region", {
    name: "The database in this browser couldn't be opened",
  });
  await notice.getByRole("button", { name: "Delete all data" }).click();
  await page
    .getByRole("alertdialog", { name: "Delete all data?" })
    .getByRole("button", { name: "Delete all data" })
    .click();
  await expectStatus(page, "full");
  expect(await page.evaluate(() => window.weekBudgetPlanner?.store.fallbackReason)).toBeUndefined();
  // The device's keys went with it, before the reload.
  expect(await countKeys(page)).toBe(0);
});

test("gives up on a leader tab that stops answering", async ({ page, context }) => {
  await page.goto(ISOLATED_URL);
  await expectStatus(page, "full");
  const other = await context.newPage();
  await other.goto(ISOLATED_URL);
  await expectStatus(other, "full");
  // The first tab leads. Muting its channel stands in for a frozen background tab.
  await page.evaluate(() => {
    BroadcastChannel.prototype.postMessage = (): void => {};
  });
  const started = performance.now();
  const outcome = await tryLoading(other);
  expect(outcome).toBe("gave up");
  expect(performance.now() - started).toBeLessThan(15_000);
});
