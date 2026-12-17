import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, flush, Match, onSettled, Show, Switch } from "solid-js";

import { ActivitiesPage } from "./activity/ActivitiesPage.tsx";
import * as edit from "./activity/edit.ts";
import { LiveRegion } from "./announcement/LiveRegion.tsx";
import { NavigationBar } from "./navigation/NavigationBar.tsx";
import { NavigationRail } from "./navigation/NavigationRail.tsx";
import { follow } from "./page/history.ts";
import { createPath, createTitle, NAMES, type Page } from "./page/index.ts";
import { WeekPage } from "./page/WeekPage.tsx";
import { DragChip } from "./placing/DragChip.tsx";
import * as placing from "./placing/index.ts";
import { PLACING_TOOLBAR_ID, PlacingToolbar } from "./placing/PlacingToolbar.tsx";
import type { Activity } from "./plan/activity/index.ts";
import * as planner from "./planner/index.ts";
import { SettingsPage } from "./settings/SettingsPage.tsx";
import type { PlanStore } from "./storage/plan-store.ts";
import type { SyncingStatus } from "./syncing/index.ts";
import * as snackbar from "./snackbar/index.ts";
import { Snackbar } from "./snackbar/Snackbar.tsx";
import { TopAppBar } from "./top-app-bar/TopAppBar.tsx";
import { animate } from "./week/transition.ts";
import { sanitizeIndex as sanitizeDayIndex } from "./plan/day.ts";

/** The path the app is served from, `/week-budget-planner/` (see vite.config.ts). */
const BASE = import.meta.env.BASE_URL;

/** A tab no one can see loses nothing by reloading into the new version. */
function reloadWhenHidden(): void {
  if (document.visibilityState === "hidden") location.reload();
}

/** Whether a key press goes to a field, where Ctrl/Cmd+Z undoes typing instead of a change. */
const isInField = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.matches("input, select, textarea"));

/** Escape stops placing, wherever focus is, except in a field, where it belongs to the field. */
function stopPlacingOnEscape(event: KeyboardEvent): void {
  if (event.key !== "Escape" || placing.current() === undefined || isInField(event.target)) return;

  placing.stop();
}

/**
 * Asks before the tab closes or reloads while a change is still saving, since it would be lost (see
 * Writes and undo in docs/spec/persistence.md). The browser shows its own question.
 */
function askBeforeLeaving(event: BeforeUnloadEvent): void {
  event.preventDefault();
}

/**
 * A tab on a newer version took over while this one ran, and the planner stopped every change:
 * reloads now when hidden, else asks to reload with the plan on screen read-only, and reloads once
 * the tab is hidden.
 *
 * @param signal - Stops waiting for the tab to be hidden when it aborts.
 */
function leaveForNewerVersion(signal: AbortSignal): void {
  if (document.visibilityState === "hidden") {
    location.reload();
    return;
  }

  snackbar.show({
    message:
      "Week Budget Planner was updated in another tab. This tab can't save until it reloads.",
    isLasting: true,
    action: {
      label: "Reload",
      run: () => {
        location.reload();
      },
    },
  });
  document.addEventListener("visibilitychange", reloadWhenHidden, { signal });
}

/** The full page when a newer version saved the plan: nothing else can be shown or changed. */
function NewerVersionPage(): JSX.Element {
  return (
    <main class="newer-version" data-testid="newer-version">
      <h1 id="newer-version-title" class="headline-small">
        Your plan was saved by a newer version
      </h1>
      <p id="newer-version-text" class="body-large">
        Reload to update Week Budget Planner. Your plan is safe, and nothing was changed.
      </p>
      <button
        type="button"
        class="button"
        data-variant="filled"
        aria-describedby="newer-version-title newer-version-text"
        onClick={() => {
          location.reload();
        }}
      >
        Reload
      </button>
    </main>
  );
}

/** The page for an address with no page: says so, and leads to the week. */
function NotFound(): JSX.Element {
  return (
    <>
      <p class="body-large page-content">There's no page at this address.</p>
      <a class="page-content" href={createPath("week", BASE)}>
        Go to the week
      </a>
    </>
  );
}

/**
 * Starts syncing when this device syncs in a group, at the full storage level. A device that
 * doesn't sync loads only the small module that asks the vault, after the plan opened, and none of
 * the engine or the transport (see docs/LOADING.md).
 *
 * @param onStatus - Called whenever syncing's status changes, in the tab that runs it.
 */
async function startSyncingIfOn(
  signal: AbortSignal,
  onStatus: (status: SyncingStatus) => void,
): Promise<"started" | "off"> {
  const group = await import("./sync/group.ts");
  const groupId = await group.load();
  if (groupId === undefined || groupId === "unavailable") return "off";

  const syncing = await import("./syncing/index.ts");
  const started = await syncing.start({ signal, onStatus });
  if (started !== "started") console.warn("[app] syncing couldn't start", started);

  return started === "started" ? started : "off";
}

/**
 * The app: the navigation, the page the address names, the live regions and the snackbar. It opens
 * storage, loads the example week on first run, and follows changes from other tabs.
 */
export function App(): JSX.Element {
  const [page, setPage] = createSignal<Page>("week");
  // Today's weekday, read once as the app starts (Temporal's 1 for Monday is the week's 0).
  const today = sanitizeDayIndex(Temporal.Now.plainDateISO().dayOfWeek - 1);
  const [current, setCurrent] = createSignal<planner.Planner>();
  /** Where the plan is kept, which Settings › Your data exports, imports and deletes. */
  const [store, setStore] = createSignal<PlanStore>();
  /**
   * Syncing's status in the tab that runs it, undefined elsewhere and before it starts. The screens
   * that show it are SantaClaas/week-budget-planner#99.
   */
  const [syncingStatus, setSyncingStatus] = createSignal<SyncingStatus>();
  const showSyncingStatus = (status: SyncingStatus): void => {
    setSyncingStatus(status);
  };
  /** The planner and its store, once both are open. */
  const findOpened = (): { planner: planner.Planner; store: PlanStore } | undefined => {
    const openedPlanner = current();
    const openedStore = store();
    if (openedPlanner === undefined || openedStore === undefined) return undefined;

    return { planner: openedPlanner, store: openedStore };
  };
  /**
   * A newer version saved the plan before this tab started, so it shows nothing else (see "Tabs on
   * different versions" in docs/spec/persistence.md).
   */
  const [isFromNewerVersion, setIsFromNewerVersion] = createSignal(false);
  let heading: HTMLHeadingElement | undefined;

  /** Shows the page, and on a move from a link takes focus to its heading, so it's read out. */
  function showPage(shown: Page, cause: "link" | "history"): void {
    setPage(shown);
    document.title = createTitle(shown);
    if (cause === "history") return;

    // The new page renders now, so its heading and the section the address names are in place.
    flush();
    heading?.focus();
    if (location.hash === "") return;

    document.querySelector(`#${CSS.escape(location.hash.slice(1))}`)?.scrollIntoView();
  }

  /**
   * The rail's "New activity": opens the form in the list on the page, the pane on Week or the
   * Activities page. From another page, it moves to the Activities page first.
   */
  function openNewActivity(): void {
    if (current()?.isOutdated() === true) return;

    if (page() !== "week" && page() !== "activities") {
      history.pushState(null, "", createPath("activities", BASE));
      showPage("activities", "link");
    }

    edit.openNew();
  }

  /**
   * Placing from the Activities page moves to the week, where the slots are, and focus goes to the
   * placing toolbar, which says what's placing.
   */
  function showWeekForPlacing(): void {
    history.pushState(null, "", createPath("week", BASE));
    showPage("week", "link");
    document.querySelector<HTMLElement>(`#${PLACING_TOOLBAR_ID}`)?.focus();
  }

  /**
   * Add block's "New activity…": opens the new-activity form, in the pane beside the week, or on
   * the Activities page on phones, where the pane isn't shown. Once the activity is added, the form
   * closes, `onCreated` adds the block, and a phone goes back to the week to show it.
   */
  function openNewActivityForBlock(onCreated: (activity: Activity) => void): void {
    const isPaneHidden = matchMedia("(width < 52.5em)").matches;
    if (isPaneHidden) {
      history.pushState(null, "", createPath("activities", BASE));
      showPage("activities", "link");
    }

    edit.openNewThen((activity) => {
      edit.close();
      if (isPaneHidden) {
        history.pushState(null, "", createPath("week", BASE));
        showPage("week", "link");
      }

      onCreated(activity);
    });
  }

  const undoOnShortcut = (event: KeyboardEvent): void => {
    const isShortcut = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey;
    if (!isShortcut || event.key.toLowerCase() !== "z" || isInField(event.target)) return;

    event.preventDefault();
    animate(() => {
      current()?.undo();
    });
  };

  // Once a tab on a newer version took over, nothing here can change the plan: placing stops and
  // the open forms close, and the rest stays to read (see Tabs on different versions in
  // docs/spec/persistence.md).
  createEffect(
    () => current()?.isOutdated() === true,
    (isOutdated) => {
      if (!isOutdated) return;

      placing.stop();
      edit.close();
    },
  );

  onSettled(() => follow(BASE, showPage));

  onSettled(() => {
    const listening = new AbortController();
    const { signal } = listening;
    document.addEventListener("keydown", undoOnShortcut, { signal });
    document.addEventListener("keydown", stopPlacingOnEscape, { signal });
    return () => {
      listening.abort();
    };
  });

  onSettled(() => {
    // Aborts when the app goes away, and with it everything the open planner started.
    const lifetime = new AbortController();
    const { signal } = lifetime;
    // Syncing ends with the app, and also when a tab on a newer version takes over: this tab stays
    // open read-only then, and syncing's lock passes to the newer tab, which can save what it gets.
    const syncingLifetime = new AbortController();
    const syncingSignal = syncingLifetime.signal;
    signal.addEventListener(
      "abort",
      () => {
        syncingLifetime.abort();
      },
      { once: true },
    );

    async function start(): Promise<void> {
      const result = await planner.open({
        showSnackbar: snackbar.show,
        onNewerVersion: () => {
          syncingLifetime.abort();
          leaveForNewerVersion(signal);
        },
        // Listening only while a save runs keeps the page in the back/forward cache otherwise.
        onSavingChange: (isSaving) => {
          if (isSaving) {
            window.addEventListener("beforeunload", askBeforeLeaving, { signal });
            return;
          }

          window.removeEventListener("beforeunload", askBeforeLeaving);
        },
      });
      if (result === "newer-version") {
        setIsFromNewerVersion(true);
        return;
      }

      // The app went away while the plan was opening.
      if (signal.aborted) {
        result.planner.stop();
        return;
      }

      signal.addEventListener(
        "abort",
        () => {
          result.planner.stop();
        },
        { once: true },
      );
      setStore(result.store);
      setCurrent(result.planner);
      // A hook for the browser tests, which still drive the store directly in places, and turn
      // syncing on until a screen can.
      Object.assign(window, {
        weekBudgetPlanner: {
          store: result.store,
          planner: result.planner,
          syncing: {
            status: syncingStatus,
            turnOn: async () => {
              const syncing = await import("./syncing/index.ts");
              return syncing.turnOn({ signal: syncingSignal, onStatus: showSyncingStatus });
            },
            /** Opens a code; `confirm` decides on the device that comes with it. */
            invite: async (confirm: Parameters<typeof import("./syncing/index.ts").invite>[0]) => {
              const syncing = await import("./syncing/index.ts");
              return syncing.invite(confirm);
            },
            /** This device's key, while syncing runs in this tab. */
            readSelf: async () => {
              const syncing = await import("./syncing/index.ts");
              return syncing.readSelf();
            },
            /** Removes the device with this key from the group. */
            remove: async (device: string) => {
              const [syncing, { parseDeviceKey }] = await Promise.all([
                import("./syncing/index.ts"),
                import("./device/index.ts"),
              ]);
              const parsed = parseDeviceKey(device);
              return parsed === undefined ? "invalid-key" : syncing.remove(parsed);
            },
            /** Joins with a code, taking the group's plan when the plan here is the person's. */
            join: async (code: string, showComparison: (comparison: string) => void) => {
              const syncing = await import("./syncing/index.ts");
              return syncing.join(code, {
                // Syncing's own signal, like turnOn's, so a newer tab takes syncing over.
                signal: syncingSignal,
                onStatus: showSyncingStatus,
                showComparison,
                choosePlan: () => Promise.resolve("group"),
              });
            },
          },
        },
      });
      if (result.store.level === "full") {
        startSyncingIfOn(syncingSignal, showSyncingStatus).catch((error: unknown) => {
          console.error("[app] syncing couldn't start", error);
        });
      }
    }

    // Opening falls back to a lower storage level by itself, so an error here is a bug.
    start().catch((error: unknown) => {
      console.error("[app] couldn't open the plan", error);
    });
    return () => {
      lifetime.abort();
    };
  });

  return (
    <Show when={!isFromNewerVersion()} fallback={<NewerVersionPage />}>
      <NavigationRail
        current={page()}
        base={BASE}
        onNewActivity={openNewActivity}
        isReadOnly={current()?.isOutdated() === true}
      />
      <main>
        <TopAppBar
          title={NAMES[page()]}
          base={BASE}
          planner={current()}
          headingRef={(element) => {
            heading = element;
          }}
        />
        {/* An address with no page needs no plan, so it shows at once. */}
        <Show when={page() !== "not-found"} fallback={<NotFound />}>
          <Show when={findOpened()} fallback={<p class="page-content">Opening your plan…</p>}>
            {(opened) => (
              <Switch>
                <Match when={page() === "week"}>
                  <WeekPage
                    plan={opened().planner.plan()}
                    planner={opened().planner}
                    store={opened().store}
                    today={today}
                    onNewActivity={openNewActivityForBlock}
                  />
                </Match>
                <Match when={page() === "activities"}>
                  <ActivitiesPage
                    plan={opened().planner.plan()}
                    planner={opened().planner}
                    store={opened().store}
                    onStartPlacing={showWeekForPlacing}
                  />
                </Match>
                <Match when={page() === "settings"}>
                  <SettingsPage
                    plan={opened().planner.plan()}
                    planner={opened().planner}
                    store={opened().store}
                  />
                </Match>
              </Switch>
            )}
          </Show>
        </Show>
      </main>
      <Show when={current()}>
        {(opened) => (
          <>
            {/* Placing picks slots on the week, so its toolbar shows with the week. */}
            <Show when={page() === "week"}>
              <PlacingToolbar plan={opened().plan()} planner={opened()} />
            </Show>
            <DragChip plan={opened().plan()} />
          </>
        )}
      </Show>
      <NavigationBar current={page()} base={BASE} />
      <LiveRegion />
      <Snackbar />
    </Show>
  );
}
