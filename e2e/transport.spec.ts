import {
  expect,
  test,
  type Browser,
  type ConsoleMessage,
  type Page,
  type Route,
} from "@playwright/test";

import { expectStatus } from "./app.ts";
import { startRelayProxy } from "./relay-proxy.ts";

// The transport (crates/transport) against the Rust server's relay and node, from its worker, under
// the server's headers: the policy, Trusted Types and cross-origin isolation. Runs with
// `pnpm test:server`, which builds the module first. The transport check page drives it, since
// nothing in the app turns syncing on yet (see crates/transport/README.md).

const ORIGIN = "http://127.0.0.1:4313";
const BASE = "/week-budget-planner/";
const CHECK_URL = `${ORIGIN}${BASE}transport-check.html`;
/** The paths only the transport asks for: the server's node, and the relay. */
const TRANSPORT_PATHS = new Set(["/node", "/ping", "/relay"]);

const SERVER_PORT = 4313;

/** Whether a request is the transport's: the module, its worker's code, the relay or the node. */
const isTransportPath = (path: string): boolean =>
  TRANSPORT_PATHS.has(path) || path.includes("transport");

/** A proxy in front of the server, closed when the test's scope ends. */
async function openProxy() {
  const proxy = await startRelayProxy(SERVER_PORT);
  return Object.assign(proxy, { [Symbol.asyncDispose]: () => proxy.close() });
}

/** Collects what the page logs as an error, policy violations included. */
function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message: ConsoleMessage) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(String(error)));
  return errors;
}

async function readOutcome(page: Page, timeout: number): Promise<string | undefined> {
  await page.waitForFunction(
    () => document.documentElement.dataset["outcome"] !== undefined,
    null,
    {
      timeout,
    },
  );
  return page.evaluate(() => document.documentElement.dataset["outcome"]);
}

test("echoes bytes through the relay to the server's node, from a worker", async ({ page }) => {
  const errors = collectErrors(page);
  const response = await page.goto(CHECK_URL);
  expect(response?.headers()["content-security-policy"]).toContain(
    "require-trusted-types-for 'script'",
  );
  expect(await readOutcome(page, 20_000)).toBe("echoed");
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  expect(errors).toEqual([]);
});

test("syncs the example week between two devices through the relay, with the engine", async ({
  page,
}) => {
  // Two transports in one page, each a device with its rows in memory: the engine, its link, the
  // codec and the framing on the real module, through the server's relay.
  const errors = collectErrors(page);
  await page.goto(`${ORIGIN}${BASE}sync-check.html`);
  expect(await readOutcome(page, 40_000)).toBe("synced");
  expect(errors).toEqual([]);
});

test("a relay that never answers ends in the timeout, not a hang", async ({ page }) => {
  // The connection opens, and nothing ever comes back: how iroh sees a relay that a network blocks.
  await using proxy = await openProxy();
  proxy.setMode("silent");
  await page.goto(`${proxy.origin}${BASE}transport-check.html?timeout=2000`);
  expect(await readOutcome(page, 10_000)).toBe("timeout");
  expect(proxy.countRelayConnections()).toBeGreaterThan(0);
});

test("a missing relay ends in the timeout, not a hang", async ({ page }) => {
  await using proxy = await openProxy();
  proxy.setMode("refuse");
  await page.goto(`${proxy.origin}${BASE}transport-check.html?timeout=2000`);
  expect(await readOutcome(page, 10_000)).toBe("timeout");
});

test("reaches the server's node again after the relay drops and comes back", async ({ page }) => {
  await using proxy = await openProxy();
  await page.goto(`${proxy.origin}${BASE}transport-check.html?timeout=30000`);
  expect(await readOutcome(page, 40_000)).toBe("echoed");
  const before = proxy.countRelayConnections();

  // The relay goes away and comes back: its connections drop, and the next one is refused once.
  proxy.setMode("refuse");
  proxy.dropRelay();
  await page.waitForTimeout(500);
  proxy.setMode("pass");
  // The node connects again on its own, after a backoff.
  await page.getByRole("button", { name: "Send again" }).click();
  expect(await readOutcome(page, 40_000)).toBe("echoed");
  expect(proxy.countRelayConnections()).toBeGreaterThan(before);
});

// The page fetches /node itself, so Playwright can answer it, unlike the worker's relay.
const SERVER_ANSWERS = [
  {
    outcome: "no-server",
    when: "nothing answers",
    answer: (route: Route) => route.abort("connectionrefused"),
  },
  {
    outcome: "no-node",
    when: "the server has no /node",
    answer: (route: Route) => route.fulfill({ status: 404 }),
  },
  {
    outcome: "unreadable-node",
    when: "/node describes no node",
    answer: (route: Route) => route.fulfill({ json: { id: "not the field it reads" } }),
  },
];

for (const { outcome, when, answer } of SERVER_ANSWERS) {
  test(`ends in ${outcome} when ${when}`, async ({ page }) => {
    await page.route("**/node", answer);
    await page.goto(CHECK_URL);
    expect(await readOutcome(page, 10_000)).toBe(outcome);
  });
}

test("approves a real passkey's answer for its challenge, and refuses it for another", async ({
  page,
}) => {
  const errors = collectErrors(page);
  // A passkey's relying party is a host name, never an IP address, so this test asks for localhost.
  const client = await page.context().newCDPSession(page);
  await client.send("WebAuthn.enable");
  await client.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await page.goto(`http://localhost:${SERVER_PORT}${BASE}transport-check.html?check=passkey`);
  expect(await readOutcome(page, 10_000)).toBe("verified");
  expect(errors).toEqual([]);
});

test("refuses a timeout that isn't a whole number of milliseconds", async ({ page }) => {
  for (const timeout of ["soon", "1.5", "0", "-100", ""]) {
    await page.goto(`${CHECK_URL}?timeout=${timeout}`);
    expect(await readOutcome(page, 10_000), timeout).toBe("invalid-timeout");
  }
});

test("the app's normal start asks for nothing of the transport's", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (request) => {
    asked.push(new URL(request.url()).pathname);
  });
  await page.goto(`${ORIGIN}${BASE}`);
  await expectStatus(page, "full");
  expect(asked.filter((path) => isTransportPath(path))).toEqual([]);
});

test("turning syncing on starts the engine through the relay, and a reload starts it again", async ({
  page,
}) => {
  const errors = collectErrors(page);
  await page.goto(`${ORIGIN}${BASE}`);
  await expectStatus(page, "full");
  const readStatus = () => page.evaluate(() => window.weekBudgetPlanner?.syncing.status());

  expect(await page.evaluate(() => window.weekBudgetPlanner?.syncing.turnOn())).toBe("started");
  // Alone: this device is in a group of one, and its node reached the relay.
  await expect.poll(readStatus, { timeout: 20_000 }).toBe("alone");

  await page.reload();
  await expectStatus(page, "full");
  await expect.poll(readStatus, { timeout: 20_000 }).toBe("alone");
  // The database engine's emnapi checks whether `new Function` works, on every load of the app
  // (see Trusted Types in docs/spec/security.md); anything else is a bug.
  const emnapiCheck =
    "This document requires 'TrustedScript' assignment and no 'default' policy for 'TrustedScript' has been defined. The action has been blocked.";
  expect(errors.filter((error) => error !== emnapiCheck)).toEqual([]);
});

/** A device: a browser context of its own, with the app open at the full level. */
async function openDevice(browser: Browser): Promise<{ page: Page } & AsyncDisposable> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${ORIGIN}${BASE}`);
  await expectStatus(page, "full");
  return { page, [Symbol.asyncDispose]: () => context.close() };
}

const readSyncingStatus = (page: Page) =>
  page.evaluate(() => window.weekBudgetPlanner?.syncing.status());

const readActivities = (page: Page) =>
  page.evaluate(() => window.weekBudgetPlanner?.planner.plan().activities);

/** Turns syncing on, and waits until this device is alone in its group on the relay. */
async function turnSyncingOn(page: Page): Promise<void> {
  expect(await page.evaluate(() => window.weekBudgetPlanner?.syncing.turnOn())).toBe("started");
  await expect.poll(() => readSyncingStatus(page), { timeout: 20_000 }).toBe("alone");
}

/**
 * Opens a code on a device, which lets in whatever comes with it, as a person confirming would,
 * and notes the comparison digits it shows.
 */
async function invite(page: Page): Promise<string> {
  const invited = await page.evaluate(() =>
    window.weekBudgetPlanner?.syncing.invite((request) => {
      document.documentElement.dataset["comparison"] = request.comparison;
      return Promise.resolve(true);
    }),
  );
  if (typeof invited !== "object") throw new TypeError(`No code: ${String(invited)}.`);

  return invited.code;
}

/** Joins with a code, noting the comparison digits this device shows. */
const join = (page: Page, code: string) =>
  page.evaluate(
    (text) =>
      window.weekBudgetPlanner?.syncing.join(text, (comparison) => {
        document.documentElement.dataset["comparison"] = comparison;
      }),
    code,
  );

const readComparison = (page: Page) =>
  page.evaluate(() => document.documentElement.dataset["comparison"]);

/** Renames the activity at `index` as an action in the planner. */
const renameActivity = (page: Page, index: number, name: string) =>
  page.evaluate(
    ({ at, to }) => {
      window.weekBudgetPlanner?.planner.change((plan) => ({
        ...plan,
        activities: plan.activities.map((activity, each) =>
          each === at ? { ...activity, name: to } : activity,
        ),
      }));
    },
    { at: index, to: name },
  );

test("adds a device with its code, and a change on one reaches the other through the relay", async ({
  browser,
}) => {
  // Two browser contexts: two devices, each with its own storage, on the server's relay.
  await using phone = await openDevice(browser);
  await using laptop = await openDevice(browser);
  await turnSyncingOn(phone.page);

  // The laptop's example week, which nobody kept, gives way to the phone's plan.
  expect(await join(laptop.page, await invite(phone.page))).toBe("joined");
  // Both showed the same digits, for the person to compare.
  expect(await readComparison(laptop.page)).toMatch(/^\d{3} \d{3}$/u);
  expect(await readComparison(phone.page)).toBe(await readComparison(laptop.page));
  const phonePlan = await readActivities(phone.page);
  await expect.poll(() => readActivities(laptop.page), { timeout: 20_000 }).toEqual(phonePlan);
  await expect.poll(() => readSyncingStatus(laptop.page), { timeout: 20_000 }).toBe("in-step");

  // A change on either reaches the other on the open connection.
  await renameActivity(phone.page, 0, "Office");
  await expect
    .poll(async () => (await readActivities(laptop.page))?.[0]?.name, { timeout: 20_000 })
    .toBe("Office");
  await renameActivity(laptop.page, 1, "Library");
  await expect
    .poll(async () => (await readActivities(phone.page))?.[1]?.name, { timeout: 20_000 })
    .toBe("Library");
});

test("a code works once: a second device with the same code is declined", async ({ browser }) => {
  await using phone = await openDevice(browser);
  await using first = await openDevice(browser);
  await using second = await openDevice(browser);
  await turnSyncingOn(phone.page);
  const code = await invite(phone.page);

  expect(await join(first.page, code)).toBe("joined");
  expect(await join(second.page, code)).toBe("invalid-code");
});

/** This device's key, in the tab that runs syncing. */
async function readSelf(page: Page): Promise<string> {
  const self = await page.evaluate(() => window.weekBudgetPlanner?.syncing.readSelf());
  if (self === undefined) throw new TypeError("Syncing doesn't run in this tab.");

  return self;
}

test("a removed device is refused: it turns syncing off and keeps its plan, and can turn it on again", async ({
  browser,
}) => {
  await using phone = await openDevice(browser);
  await using laptop = await openDevice(browser);
  await turnSyncingOn(phone.page);
  expect(await join(laptop.page, await invite(phone.page))).toBe("joined");
  // The phone's plan arrived: "in-step" alone only says the phone has everything the laptop sent.
  const kept = await readActivities(phone.page);
  await expect.poll(() => readActivities(laptop.page), { timeout: 20_000 }).toEqual(kept);
  const laptopKey = await readSelf(laptop.page);

  expect(
    await phone.page.evaluate(
      (device) => window.weekBudgetPlanner?.syncing.remove(device),
      laptopKey,
    ),
  ).toBe("removed");
  // The phone refuses the laptop on the open connection, and the laptop turns syncing off.
  await expect.poll(() => readSyncingStatus(laptop.page), { timeout: 20_000 }).toBe("removed");

  // A change on the phone no longer reaches it, and it keeps the plan it had.
  await renameActivity(phone.page, 0, "Office");
  await laptop.page.reload();
  await expectStatus(laptop.page, "full");
  expect(await readActivities(laptop.page)).toEqual(kept);
  // After the reload, syncing stays off: the laptop's vault forgot its key and the group.
  expect(await readSyncingStatus(laptop.page)).toBeUndefined();

  // Turned on again, it's a new device in a group of one, with a new key.
  await turnSyncingOn(laptop.page);
  expect(await readSelf(laptop.page)).not.toBe(laptopKey);
});
