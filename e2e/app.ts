// Helpers for the browser tests. The app exposes its plan store and its planner as
// window.weekBudgetPlanner. The tests read the storage level and what's stored through it, which no
// control shows exactly, and drive the store directly where a test is about the store itself, such
// as an import it must refuse. Everything a user does goes through the controls.
import { expect, type Page } from "@playwright/test";

import type { PlanStore } from "../src/storage/plan-store.ts";

/** The planner's plan, the part these tests read and change. */
type TestPlan = {
  activities: readonly { readonly id: string; readonly name: string }[];
  blocks: readonly unknown[];
  dayHours: { start: number; end: number };
};

declare global {
  interface Window {
    // The planner's part these tests read. Its full type would pull the app's modules, Vite's
    // import.meta.glob among them, into the tests' own TypeScript project.
    weekBudgetPlanner?: {
      store: PlanStore;
      planner: {
        plan(): TestPlan;
        change(update: (before: TestPlan) => TestPlan): void;
      };
      /** Syncing in this tab, until a screen turns it on (SantaClaas/week-budget-planner#99). */
      syncing: {
        status(): string | undefined;
        turnOn(): Promise<string>;
        invite(
          confirm: (request: { name: string; comparison: string }) => Promise<boolean>,
        ): Promise<{ code: string } | string>;
        join(code: string, showComparison: (comparison: string) => void): Promise<string>;
        readSelf(): Promise<string | undefined>;
        remove(device: string): Promise<string>;
      };
    };
  }
}

/** The app with the cross-origin isolation headers, as `vite preview` and hosts with headers serve it. */
export const ISOLATED_URL = "http://localhost:4311/week-budget-planner/";
/** The app without them, as GitHub Pages serves it: the service worker has to add them. */
export const PAGES_URL = "http://localhost:4312/week-budget-planner/";

/** The example week: 5 activities and 8 blocks. */
const EXAMPLE_WEEK = "5 activities · 8 blocks";

/**
 * Waits until the app has opened its plan, as its store and planner report them.
 *
 * @param level - The storage level the store opened at.
 * @param plan - What the plan holds, as "5 activities · 8 blocks".
 */
export async function expectStatus(
  page: Page,
  level: "full" | "limited" | "none",
  plan = EXAMPLE_WEEK,
): Promise<void> {
  await expect
    .poll(() =>
      page
        .evaluate(() => {
          const opened = window.weekBudgetPlanner;
          if (opened === undefined) return "not open";

          const { activities, blocks } = opened.planner.plan();
          return `${opened.store.level} · ${activities.length.toString()} activities · ${blocks.length.toString()} blocks`;
        })
        // A reload in the middle of a check ends it, which counts as not yet.
        .catch(() => "reloading"),
    )
    .toBe(`${level} · ${plan}`);
}

/** What the save status reads once the last change is saved, at each level that keeps it. */
const SAVED = { full: "Saved in this browser", limited: "Saved in limited storage" } as const;

/**
 * Waits until the last change is saved, as the save status in the top app bar says (see Writes and
 * undo in docs/spec/persistence.md). Call it before a reload that should keep a change: a reload
 * while the save is still running loses it, so the test would race the save instead of checking
 * that a saved change survives.
 *
 * @param level - The storage level, whose saved text the status reads.
 */
export async function expectSaved(page: Page, level: "full" | "limited" = "full"): Promise<void> {
  // A change to the blocks runs inside the week's View Transition, a frame or more after the key or
  // click that made it, so until the transition ends the status can still read "Saved" from before.
  // Element-scoped transitions aren't in TypeScript's DOM types yet, hence the `in` check.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const week = document.querySelector(".week-scroller");
        const isWeekChanging =
          week !== null && "activeViewTransition" in week && week.activeViewTransition !== null;
        return isWeekChanging || document.activeViewTransition !== null;
      }),
    )
    .toBe(false);
  await expect(page.getByRole("link", { name: SAVED[level], exact: true })).toBeVisible();
}

/**
 * Makes every save from now on wait before it starts, as a slow disk or a busy leader tab would.
 *
 * @param milliseconds - How long each save waits.
 */
export async function delaySaves(page: Page, milliseconds: number): Promise<void> {
  await page.evaluate((delay) => {
    const store = window.weekBudgetPlanner?.store;
    if (store === undefined) throw new Error("The app hasn't opened its storage.");

    // The planner calls the store's method on this same object, so replacing it delays its saves.
    const save = store.save.bind(store);
    store.save = async (...parameters) => {
      await new Promise((resolve) => {
        setTimeout(resolve, delay);
      });
      return save(...parameters);
    };
  }, milliseconds);
}

/** Removes the plan's first block, as a user's change would. */
export async function removeFirstBlock(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const store = window.weekBudgetPlanner?.store;
    if (store === undefined) throw new Error("The app hasn't opened its storage.");

    const loaded = await store.load();
    if (loaded === "newer-version") throw new Error("A newer version saved the plan.");

    const { plan } = loaded;
    const saved = await store.save(
      plan,
      { ...plan, blocks: plan.blocks.slice(1) },
      Temporal.Now.instant(),
    );
    if (saved === "newer-version") throw new Error("A newer version saved the plan.");
  });
}

/**
 * Imports a file through the store. Resolves to why the import was refused ("invalid-file",
 * "needs-database", "newer-version"), or to "imported" once the page has reloaded with the
 * imported plan.
 */
export async function importFile(
  page: Page,
  name: string,
  bytes: readonly number[],
  type = "",
): Promise<string> {
  const reloaded = page.waitForEvent("load");
  const result = await page
    .evaluate(
      ({ name: fileName, bytes: content, type: fileType }) => {
        const store = window.weekBudgetPlanner?.store;
        if (store === undefined) throw new Error("The app hasn't opened its storage.");

        return store.importFile(new File([new Uint8Array(content)], fileName, { type: fileType }));
      },
      { name, bytes: [...bytes], type },
    )
    // A database import reloads every tab, which ends this page's script before it can answer.
    .catch(() => "imported");
  if (result === "imported") await reloaded;

  return result;
}

export const encodeText = (text: string): number[] => [...new TextEncoder().encode(text)];

/** Exports the database, as Settings will: its file name and its bytes. */
export function exportDatabase(page: Page): Promise<{ name: string; bytes: number[] }> {
  return page.evaluate(async () => {
    const store = window.weekBudgetPlanner?.store;
    if (store === undefined) throw new Error("The app hasn't opened its storage.");

    const file = await store.exportFile(Temporal.Now.plainDateTimeISO());
    if (file === "newer-version") throw new Error("A newer version saved the plan.");

    return { name: file.filename, bytes: [...new Uint8Array(await file.blob.arrayBuffer())] };
  });
}

/** Loads the plan, and says whether it came back or the call gave up. */
export function tryLoading(page: Page): Promise<"answered" | "gave up"> {
  return page.evaluate(async () => {
    const store = window.weekBudgetPlanner?.store;
    if (store === undefined) throw new Error("The app hasn't opened its storage.");

    try {
      // Whether the plan came back or a newer version has it, the call was answered.
      void (await store.load());
    } catch {
      return "gave up";
    }

    return "answered";
  });
}

/**
 * The description Chromium gives the button with this name, which is what screen readers hear.
 * Playwright's toHaveAccessibleDescription computes its own, which found none when the reload
 * prompt's description came from an <output>, so this asks Chromium's accessibility tree.
 */
export async function readDescription(page: Page, buttonName: string): Promise<string | undefined> {
  const session = await page.context().newCDPSession(page);
  const { nodes } = await session.send("Accessibility.getFullAXTree");
  const button = nodes.find(
    (node) => node.role?.value === "button" && node.name?.value === buttonName,
  );
  const description: unknown = button?.description?.value;
  return typeof description === "string" ? description : undefined;
}

/**
 * Puts a key in the keys' database as src/device/key.ts keeps it, for a test of what deletes it,
 * without turning syncing on.
 */
export function keepKey(page: Page): Promise<void> {
  return page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("week-budget-planner-keys", 1);
        request.addEventListener("upgradeneeded", () => {
          request.result.createObjectStore("keys");
        });
        request.addEventListener("error", () => {
          reject(new Error("The keys' database didn't open.", { cause: request.error }));
        });
        request.addEventListener("success", () => {
          const transaction = request.result.transaction("keys", "readwrite");
          transaction.objectStore("keys").put({ ciphertext: new ArrayBuffer(48) }, "node");
          transaction.addEventListener("complete", () => {
            request.result.close();
            resolve();
          });
        });
      }),
  );
}

/** How many records the keys' database holds. */
export function countKeys(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const request = indexedDB.open("week-budget-planner-keys", 1);
        request.addEventListener("error", () => {
          reject(new Error("The keys' database didn't open.", { cause: request.error }));
        });
        request.addEventListener("success", () => {
          const counted = request.result.transaction("keys").objectStore("keys").count();
          counted.addEventListener("success", () => {
            request.result.close();
            resolve(counted.result);
          });
        });
      }),
  );
}
