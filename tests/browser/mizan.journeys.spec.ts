import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { cardHtml, cardPdf, savingsHtml } from "../fixtures/statements";

type Theme = "light" | "dark";

const ACCOUNT = "Everyday Checking";
const IMPORTED_MERCHANT = "KEELLS";
const MANUAL_MERCHANT = "JOURNEY COFFEE";

function projectTheme(testInfo: TestInfo): Theme {
  return testInfo.project.metadata.theme === "dark" ? "dark" : "light";
}

function safeSlug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function testIdentity(testInfo: TestInfo): string {
  const key = safeSlug(`${testInfo.project.name}-${testInfo.titlePath.join("-")}`).slice(0, 72);
  return `${key}@example.test`;
}

function todayIso(): string {
  const today = new Date();
  return [
    today.getFullYear(),
    String(today.getMonth() + 1).padStart(2, "0"),
    String(today.getDate()).padStart(2, "0"),
  ].join("-");
}

function dayFirst(isoDate: string): string {
  const [year, month, day] = isoDate.split("-");
  return `${day}/${month}/${year}`;
}

async function activate(locator: Locator): Promise<void> {
  const target = locator.first();
  await expect(target).toBeVisible();
  await expect(target).toBeEnabled();
  await target.focus();
  await expect(target).toBeFocused();
  await target.press("Enter");
}

async function enterText(locator: Locator, value: string): Promise<void> {
  await expect(locator).toBeVisible();
  await locator.focus();
  await expect(locator).toBeFocused();
  await locator.fill(value);
}

async function chooseOption(locator: Locator, option: string | { label: string }): Promise<void> {
  await expect(locator).toBeVisible();
  await locator.focus();
  await expect(locator).toBeFocused();
  await locator.selectOption(option);
}

function syncChip(page: Page): Locator {
  return page.locator(".sync-chip").first();
}

function balanceConfidenceChip(page: Page): Locator {
  return page.locator(".balance-confidence-chip").first();
}

async function waitForWorkspace(page: Page): Promise<void> {
  await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
  if (await syncChip(page).count()) {
    await expect(syncChip(page)).toHaveText(/Synced|Syncing/);
  } else {
    await expect(balanceConfidenceChip(page)).toBeVisible();
  }
}

/**
 * A household write is debounced for 250 ms. Waiting past that boundary before
 * asserting "Synced" prevents an already-synced pre-edit chip from satisfying
 * the assertion before the write has started.
 */
async function waitForCloudSave(page: Page): Promise<void> {
  await page.waitForTimeout(350);
  if (await syncChip(page).count()) {
    await expect(syncChip(page)).toHaveText("Synced", { timeout: 15_000 });
  } else {
    await expect(balanceConfidenceChip(page)).toHaveAttribute("title", /^Synced/, { timeout: 15_000 });
  }
}

async function assertNoSeriousAxeViolations(page: Page): Promise<void> {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const violations = result.violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      targets: violation.nodes.map((node) => node.target),
    }));
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await testInfo.attach(name, {
    body: await page.screenshot({ fullPage: true }),
    contentType: "image/png",
  });
}

async function expectHorizontalInset(parent: Locator, child: Locator, minimum: number): Promise<void> {
  const [parentBox, childBox] = await Promise.all([parent.boundingBox(), child.boundingBox()]);
  expect(parentBox).not.toBeNull();
  expect(childBox).not.toBeNull();
  expect(childBox!.x - parentBox!.x).toBeGreaterThanOrEqual(minimum);
  expect((parentBox!.x + parentBox!.width) - (childBox!.x + childBox!.width)).toBeGreaterThanOrEqual(minimum);
}

async function openView(
  page: Page,
  name: "Balance" | "Sort" | "Ledger" | "Trend",
): Promise<void> {
  const navigation = page.getByRole("navigation", { name: "Primary" });
  const destination = navigation.getByRole("button", { name: new RegExp(`^${name}(?:,|$)`) });
  await activate(destination);
  await expect(destination).toHaveAttribute("aria-current", "page");
  if (name === "Ledger" || name === "Trend") {
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  }
}

async function setupSoloHousehold(
  page: Page,
  testInfo: TestInfo,
  options: { captureOnboarding?: boolean } = {},
): Promise<void> {
  const email = testIdentity(testInfo);
  const householdName = `${testInfo.project.name} household`;

  await page.goto("/");
  await page.waitForFunction(() =>
    typeof (globalThis as typeof globalThis & {
      __mizanEmulatorSignIn?: (email: string) => Promise<void>;
    }).__mizanEmulatorSignIn === "function");
  await page.evaluate(async (identity) => {
    const signIn = (globalThis as typeof globalThis & {
      __mizanEmulatorSignIn?: (email: string) => Promise<void>;
    }).__mizanEmulatorSignIn;
    if (!signIn) throw new Error("The Firebase emulator sign-in hook is unavailable.");
    await signIn(identity);
  }, email);

  await expect(page.getByRole("heading", { name: "Choose a Firestore household" })).toBeVisible();
  await activate(page.getByRole("button", { name: "Create household", exact: true }));

  const createDialog = page.getByRole("dialog", { name: "Create a household" });
  await enterText(createDialog.getByLabel("Household name"), householdName);
  await activate(createDialog.getByRole("button", { name: "Create household", exact: true }));

  const onboarding = page.locator(".onboard-form");
  await expect(page.getByRole("heading", { name: "Set up your household" })).toBeVisible();
  await expect(onboarding.locator("label.field")).toHaveCount(4);
  await expect(onboarding).not.toContainText(/locale|colou?r|beneficiary|funding owner/i);
  await enterText(onboarding.getByLabel("Name", { exact: true }), "Alex");
  await enterText(onboarding.getByLabel("Monthly take-home"), "5000");
  await enterText(onboarding.getByLabel("Currency", { exact: true }), "LKR");
  await enterText(onboarding.getByLabel("Savings target (%)"), "25");

  if (options.captureOnboarding) {
    await assertNoSeriousAxeViolations(page);
    await capture(page, testInfo, "minimal-onboarding");
  }

  await activate(onboarding.getByRole("button", { name: "Get started" }));
  await waitForWorkspace(page);
  await expect(page.getByRole("button", { name: "Balance", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.locator("html")).toHaveAttribute("data-theme", projectTheme(testInfo));
  await waitForCloudSave(page);
}

async function selectSettingsTab(
  settingsDialog: Locator,
  tabValue: string,
  tabLabel: string,
): Promise<void> {
  const compactSelect = settingsDialog.getByRole("combobox", { name: "Settings section", exact: true });
  if (await compactSelect.isVisible()) {
    await chooseOption(compactSelect, tabValue);
    return;
  }
  await activate(settingsDialog.getByRole("tab", { name: tabLabel, exact: true }));
}

async function addAccounts(page: Page, accounts: { label: string; match?: string; closingDay?: number }[]): Promise<void> {
  await activate(page.getByRole("button", { name: "Settings", exact: true }));
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  await selectSettingsTab(settings, "accounts", "Accounts & rules");
  for (const { label, match, closingDay } of accounts) {
    await activate(settings.getByRole("button", { name: "Add account" }));
    await enterText(settings.getByLabel("Account label"), label);
    if (closingDay) await enterText(settings.getByLabel(`${label} statement day`), String(closingDay));
    if (match) {
      await activate(settings.getByText("Match imported payments", { exact: true }));
      await enterText(settings.getByLabel(`${label} statement match text`), match);
    }
    await activate(settings.getByRole("button", { name: "Save account" }));
    if (match) await activate(page.getByRole("button", { name: "Apply match" }));
    await expect(settings.getByRole("list", { name: "Accounts" }).getByText(label, { exact: true })).toBeVisible();
  }
  await waitForCloudSave(page);
  await activate(settings.getByRole("button", { name: "Close Settings" }));
  await expect(settings).toBeHidden();
}

/** Balance keeps its working folded away; open it when a journey checks the figures. */
async function showWorking(page: Page): Promise<void> {
  const trigger = page.locator(".balance-view .disclosure-trigger");
  if (await trigger.getAttribute("aria-expanded") !== "true") await activate(trigger);
}

function balanceSpendMetric(page: Page): Locator {
  return page.getByRole("img", { name: /^Spent:/ });
}

function trendSpendMetric(page: Page): Locator {
  return page.locator(".selected-month-metrics > div").filter({ hasText: "Spend" });
}

async function openTransaction(page: Page, description: string): Promise<Locator> {
  const tableControl = page.getByRole("button", { name: `Open details for ${description}`, exact: true });
  const cardControl = page.locator(".transaction-card-open").filter({ hasText: description });
  await activate(await tableControl.isVisible() ? tableControl : cardControl);
  const drawer = page.getByRole("dialog", { name: description });
  await expect(drawer).toBeVisible();
  return drawer;
}

test.beforeEach(async ({ page }, testInfo) => {
  const theme = projectTheme(testInfo);
  await page.addInitScript((savedTheme) => {
    localStorage.setItem("mizan.theme", savedTheme);
  }, theme);
});

test("signs in, creates a solo household, and finishes minimal onboarding", async ({ page }, testInfo) => {
  await setupSoloHousehold(page, testInfo, { captureOnboarding: true });
  await expect(page.locator("html")).toHaveAttribute("data-theme", projectTheme(testInfo));
  await expect(page.locator('[title="Alex"]').first()).toBeVisible();

  await page.reload();
  await waitForWorkspace(page);
  await expect(page.getByRole("button", { name: "Balance", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.locator('[title="Alex"]').first()).toBeVisible();

  await assertNoSeriousAxeViolations(page);
  await capture(page, testInfo, "solo-household-after-reload");
});

test("keeps September provisional until coverage is confirmed and persists month completion", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date(2026, 9, 3, 12));
  await setupSoloHousehold(page, testInfo);
  await addAccounts(page, [{ label: ACCOUNT }]);

  await openView(page, "Ledger");
  await activate(page.locator(".page-actions").getByRole("button", { name: "Import activity" }));
  const importDialog = page.getByRole("dialog", { name: "Import" });
  await activate(importDialog.getByRole("tab", { name: "CSV export" }));
  await importDialog.locator('input[type="file"]').setInputFiles({
    name: "synthetic-september.csv", mimeType: "text/csv",
    buffer: Buffer.from(`Date,Description,Amount,Account\n20/09/2026,${IMPORTED_MERCHANT},42.75,${ACCOUNT}`),
  });
  const csvDialog = page.getByRole("dialog", { name: "Import CSV" });
  await activate(csvDialog.getByRole("button", { name: "Import 1 transaction" }));
  await expect(csvDialog.getByText("Confirm account coverage", { exact: true })).toBeVisible();
  await csvDialog.getByLabel(`${ACCOUNT} updated through`).fill("2026-09-04");
  await activate(csvDialog.getByRole("button", { name: "Confirm coverage" }));
  await activate(csvDialog.getByRole("button", { name: "Close", exact: true }));
  await openView(page, "Balance");
  await showWorking(page);

  const completeness = page.getByRole("region", { name: "Selected month completeness" });
  await expect(completeness).toContainText(`waiting for ${ACCOUNT} (expected ~9 Oct)`);
  await expect(balanceConfidenceChip(page)).toHaveText("Month provisional");
  await expect(page.locator(".balance-boundary")).toContainText("Provisional totals");
  const spendBefore = await balanceSpendMetric(page).getAttribute("aria-label");
  const savedBefore = await page.locator(".balance-saved-value").textContent();
  await assertNoSeriousAxeViolations(page);
  await capture(page, testInfo, "september-provisional");

  await activate(page.getByRole("button", { name: "Settings", exact: true }));
  const settings = page.getByRole("dialog", { name: "Settings" });
  await selectSettingsTab(settings, "accounts", "Accounts & rules");
  await activate(settings.getByRole("list", { name: "Accounts" }).getByRole("button", { name: "Edit", exact: true }));
  await enterText(settings.getByLabel(`${ACCOUNT} updated through`), "2026-09-30");
  await activate(settings.getByRole("button", { name: "Save account" }));
  await waitForCloudSave(page);
  await activate(settings.getByRole("button", { name: "Close Settings" }));

  await expect(completeness).toContainText("September 2026 · complete");
  await expect(balanceConfidenceChip(page)).toHaveText("Month complete");
  await expect(page.locator(".balance-boundary")).not.toContainText("Provisional totals");
  await expect(balanceSpendMetric(page)).toHaveAttribute("aria-label", spendBefore!);
  await expect(page.locator(".balance-saved-value")).toHaveText(savedBefore!);
  await page.reload();
  await waitForWorkspace(page);
  await expect(balanceConfidenceChip(page)).toHaveText("Month complete");
  await showWorking(page);
  await expect(completeness).toContainText("September 2026 · complete");
  await assertNoSeriousAxeViolations(page);
  await capture(page, testInfo, "september-complete-after-reload");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
});

test("imports a CSV, confirms coverage, and classifies a merchant", async ({ page }, testInfo) => {
  await setupSoloHousehold(page, testInfo);
  await addAccounts(page, [{ label: ACCOUNT }]);

  await openView(page, "Ledger");
  await activate(page.locator(".page-actions").getByRole("button", { name: "Import activity" }));
  const importDialog = page.getByRole("dialog", { name: "Import" });
  await activate(importDialog.getByRole("tab", { name: "CSV export" }));

  const date = todayIso();
  const csv = [
    "Date,Description,Amount,Account",
    `${dayFirst(date)},${IMPORTED_MERCHANT},42.75,${ACCOUNT}`,
  ].join("\n");
  await importDialog.locator('input[type="file"]').setInputFiles({
    name: "everyday-checking.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });

  const csvDialog = page.getByRole("dialog", { name: "Import CSV" });
  await expect(csvDialog).toContainText("1 row ready");
  await activate(csvDialog.getByRole("button", { name: "Import 1 transaction" }));
  await expect(csvDialog.getByText("Confirm account coverage", { exact: true })).toBeVisible();
  await csvDialog.getByRole("button", { name: "Confirm coverage" }).click();
  await expect(csvDialog.getByRole("button", { name: "Coverage confirmed" })).toBeDisabled();
  await activate(csvDialog.getByRole("button", { name: "Close", exact: true }));

  await expect(page.getByRole("button", { name: /^Sort(?:,|$)/ })).toHaveAttribute("aria-current", "page");
  const sortCard = page.locator(".sort-card").filter({ hasText: IMPORTED_MERCHANT }).first();
  await expect(sortCard).toBeVisible();
  await expect(sortCard.getByText("Who for", { exact: true })).toHaveCount(0);
  await expect(sortCard.getByRole("button", { name: /Groceries/ })).toBeVisible();
  await page.keyboard.press("1");
  await page.keyboard.press("Enter");
  await expect(sortCard).toBeHidden();

  await openView(page, "Ledger");
  const ledgerPanel = page.locator(".transactions-panel");
  await expectHorizontalInset(ledgerPanel, ledgerPanel.locator(".table-toolbar"), 14);
  await capture(page, testInfo, "ledger-spacing");

  await openView(page, "Balance");
  await activate(page.getByRole("button", { name: "Open the books", exact: true }));
  const booksDisclosure = page.locator(".books-content > .disclosure");
  const purposeSection = booksDisclosure.locator(".attribution-section");
  await expectHorizontalInset(booksDisclosure, purposeSection, 10);
  await expectHorizontalInset(purposeSection, purposeSection.locator(".attribution-heading"), 14);
  const booksSections = booksDisclosure.locator(".disclosure-panel > section");
  if (await booksSections.count() > 1) {
    const sectionBoxes = await booksSections.evaluateAll((sections) =>
      sections.map((section) => {
        const box = section.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom, width: box.width };
      }));
    expect(sectionBoxes[1]!.top - sectionBoxes[0]!.bottom).toBeGreaterThanOrEqual(14);
    expect(Math.abs(sectionBoxes[1]!.width - sectionBoxes[0]!.width)).toBeLessThanOrEqual(1);
  }
  await capture(page, testInfo, "books-purpose-spacing");
  await activate(page.locator(".books-back"));
  await expect(page.locator(".balance-view")).toBeVisible();
  await waitForCloudSave(page);
  await assertNoSeriousAxeViolations(page);
});

test("closes a month in one sitting: statements with different passwords, undo, one question, one page", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date(2026, 9, 9, 12));
  await setupSoloHousehold(page, testInfo);
  await addAccounts(page, [
    { label: "Sample Card", match: "400011", closingDay: 30 },
    { label: "Second Card", match: "5000", closingDay: 30 },
    { label: "Sample Savings", match: "123456789", closingDay: 30 },
  ]);
  const statements = [
    {
      name: "card.pdf", mimeType: "application/pdf",
      buffer: cardPdf("pdf-one", {
        card: "400011******0001", period: ["2026-09-01", "2026-09-30"], due: "2026-10-20",
        rows: [{ date: "05/09/2026", description: "KEELLS SAMPLE", amount: "300.00" }],
      }),
    },
    {
      name: "second.html", mimeType: "text/html",
      buffer: Buffer.from(cardHtml("11111111", {
        card: "5000 12** **** 0002", period: "01-Sep-2026 to 30-Sep-2026",
        rows: [{ date: "12 SEP", description: "ZEPHYR UNKNOWN TRADER", amount: 450 }],
      })),
    },
    {
      name: "savings.html", mimeType: "text/html",
      buffer: Buffer.from(savingsHtml("22222222", {
        period: "01-09-2026 to 30-09-2026",
        accounts: [{ number: "123456789012", currency: "LKR", rows: [{ date: "15-09-2026", description: "ATM WITHDRAWAL", debit: 50 }] }],
      })),
    },
  ];
  await openView(page, "Balance");

  const nextStep = page.locator("[data-close-stage]");
  await expect(nextStep).toHaveCount(1);
  await expect(nextStep).toContainText("Upload statements for 3 accounts");
  await assertNoSeriousAxeViolations(page);
  await capture(page, testInfo, "close-1-upload");
  await activate(nextStep.getByRole("button", { name: "Upload statements" }));

  const importDialog = page.getByRole("dialog", { name: "Import" });
  await importDialog.locator('input[type="file"]').setInputFiles(statements);
  const passwords = importDialog.locator('.import-passwords input[type="password"]');
  await expect(passwords).toHaveCount(2);
  await enterText(passwords.nth(0), "pdf-one");
  await enterText(passwords.nth(1), "11111111");
  await activate(importDialog.getByRole("button", { name: "Import 3 statements" }));

  // Only the file that stayed locked is asked about again.
  await expect(importDialog).toContainText("Imported 2");
  await activate(importDialog.getByRole("button", { name: /^A file uses a different/ }));
  await enterText(passwords.nth(2), "22222222");
  await capture(page, testInfo, "close-2-second-password");
  await activate(importDialog.getByRole("button", { name: "Retry 1 file" }));

  const upToDate = importDialog.getByRole("status", { name: "Accounts brought up to date" });
  await expect(upToDate.getByRole("listitem")).toHaveCount(3);
  await assertNoSeriousAxeViolations(page);
  await capture(page, testInfo, "close-3-up-to-date");

  // Undo takes back the dates and nothing else; reading the files again restores them without new rows.
  await activate(upToDate.getByRole("button", { name: "Undo" }));
  await expect(upToDate).toBeHidden();
  await waitForCloudSave(page);
  await activate(importDialog.getByRole("button", { name: "Close", exact: true }));
  await expect(nextStep).toContainText("Upload statements for 3 accounts");
  await showWorking(page);
  const spent = await balanceSpendMetric(page).getAttribute("aria-label");
  expect(spent).toMatch(/800/);

  await activate(nextStep.getByRole("button", { name: "Upload statements" }));
  await expect(importDialog.locator('.import-passwords input[type="password"]')).toHaveCount(0);
  await importDialog.locator('input[type="file"]').setInputFiles(statements);
  await expect(passwords.nth(0)).toHaveValue("");
  await enterText(passwords.nth(0), "pdf-one");
  await enterText(passwords.nth(1), "11111111");
  await activate(importDialog.getByRole("button", { name: /^A file uses a different/ }));
  await enterText(passwords.nth(2), "22222222");
  await activate(importDialog.getByRole("button", { name: "Import 3 statements" }));
  await expect(importDialog).toContainText("Imported 0; skipped 3 duplicates");
  await expect(upToDate.getByRole("listitem")).toHaveCount(3);
  await waitForCloudSave(page);
  // Nothing new came in, so there is nothing to continue to; Balance names the next step.
  await activate(importDialog.getByRole("button", { name: "Close", exact: true }));

  await expect(nextStep).toContainText(/Answer \d questions?/);
  await expect(balanceConfidenceChip(page)).toHaveText("Month complete");
  await expect(balanceSpendMetric(page)).toHaveAttribute("aria-label", spent!);
  await page.reload();
  await waitForWorkspace(page);
  await expect(nextStep).toContainText(/Answer \d questions?/);
  await capture(page, testInfo, "close-4-questions-next");

  await activate(nextStep.getByRole("button", { name: "Start" }));
  const close = page.locator(".monthly-close-view");
  await expect(close.getByText("ZEPHYR UNKNOWN TRADER").first()).toBeVisible();
  await assertNoSeriousAxeViolations(page);
  await capture(page, testInfo, "close-5-question");
  // One at a time: the next merchant takes the answered one's place until none are left.
  const merchant = close.locator(".sort-card h2");
  while (await merchant.count()) {
    const answered = (await merchant.textContent())!;
    await page.keyboard.press("1");
    await page.keyboard.press("Enter");
    await expect(close.locator(".sort-card h2", { hasText: answered })).toHaveCount(0);
  }
  await capture(page, testInfo, "close-5b-answered");
  await activate(close.getByRole("button", { name: "Continue" }));

  await expect(close.getByRole("heading", { level: 1 })).toContainText("You saved");
  await expect(close).not.toContainText("Provisional");
  await assertNoSeriousAxeViolations(page);
  await capture(page, testInfo, "close-6-read");
  await activate(close.getByRole("button", { name: "Close September" }));

  await expect(page.getByRole("heading", { name: "September is closed." })).toBeVisible();
  await waitForCloudSave(page);
  await assertNoSeriousAxeViolations(page);
  await capture(page, testInfo, "close-7-receipt");
  await activate(page.getByRole("button", { name: "Back to Balance" }));
  await page.reload();
  await waitForWorkspace(page);
  await expect(nextStep).toContainText("September is closed.");
  await expect(nextStep.getByRole("button")).toHaveText("See the receipt");
  await assertNoSeriousAxeViolations(page);
  await capture(page, testInfo, "close-8-nothing-to-do");
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
});

test("follows a large withdrawal into foreign cash, back out as spending, and undoes it safely", async ({ page }, testInfo) => {
  await setupSoloHousehold(page, testInfo);
  await addAccounts(page, [{ label: ACCOUNT }]);
  const importCsv = async (rows: string[]) => {
    await openView(page, "Ledger");
    await activate(page.locator(".page-actions").getByRole("button", { name: "Import activity" }));
    const importDialog = page.getByRole("dialog", { name: "Import" });
    await activate(importDialog.getByRole("tab", { name: "CSV export" }));
    await importDialog.locator('input[type="file"]').setInputFiles({
      name: "cash.csv", mimeType: "text/csv", buffer: Buffer.from(["Date,Description,Amount,Account", ...rows].join("\n")),
    });
    const csvDialog = page.getByRole("dialog", { name: "Import CSV" });
    await activate(csvDialog.getByRole("button", { name: /^Import 1 transaction/ }));
    await activate(csvDialog.getByRole("button", { name: "Close", exact: true }));
    await openView(page, "Balance");
  };
  await importCsv([`${dayFirst(todayIso())},ATM CASH WITHDRAWAL,60000.00,${ACCOUNT}`]);

  const ask = page.locator('[data-cash="ask"]');
  await expect(ask).toContainText("60,000");
  await assertNoSeriousAxeViolations(page);
  await capture(page, testInfo, "cash-1-question");
  await activate(ask.getByRole("button", { name: "Changed to foreign cash" }));
  const change = page.getByRole("dialog", { name: "Changed to foreign cash" });
  await enterText(change.getByLabel("Currency you got"), "SGD");
  await enterText(change.getByLabel("How much SGD"), "240");
  await expect(change).toContainText("250.00 LKR for each SGD");
  await expect(change).toContainText("None of it counts as spending yet.");
  await assertNoSeriousAxeViolations(page);
  await capture(page, testInfo, "cash-2-change");
  await activate(change.getByRole("button", { name: "Save" }));

  const pocket = page.locator('[data-cash="SGD"]');
  await expect(pocket).toContainText("SGD 240 left of SGD 240.");
  await expect(ask).toHaveCount(0);
  await activate(pocket.getByRole("button", { name: "Count what's left" }));
  const count = page.getByRole("dialog", { name: "Count what's left" });
  await enterText(count.getByLabel("SGD you have now"), "90.50");
  await expect(count).toContainText("SGD 149.50 spent, about LKR 37,375.");
  await activate(count.getByRole("button", { name: "Save" }));
  await expect(pocket).toContainText("SGD 90.50 left of SGD 240.");
  await assertNoSeriousAxeViolations(page);
  await capture(page, testInfo, "cash-3-pocket");

  // The message offers the way back, still there once the change has reached the cloud.
  await waitForCloudSave(page);
  const undo = page.locator(".workspace-alert").getByRole("button", { name: "Undo", exact: true });
  await activate(undo);
  await expect(pocket).toContainText("SGD 240 left of SGD 240.");
  await activate(pocket.getByRole("button", { name: "Count what's left" }));
  await enterText(count.getByLabel("SGD you have now"), "40");
  await activate(count.getByRole("button", { name: "Save" }));
  await expect(undo).toBeVisible();

  // An import skips rows it already knows, so the offer to undo ends when one starts.
  await importCsv([`${dayFirst(todayIso())},${IMPORTED_MERCHANT},42.75,${ACCOUNT}`]);
  await expect(undo).toHaveCount(0);
  await waitForCloudSave(page);
  await page.reload();
  await waitForWorkspace(page);
  await expect(pocket).toContainText("SGD 40 left of SGD 240.");
  await showWorking(page);
  await expect(page.locator(".accounted-bar")).toContainText(/Over the plan by.*46,293/);
});

test("adds, edits, and deletes a transaction with reload-stable Balance and Trend totals", async ({ page }, testInfo) => {
  await setupSoloHousehold(page, testInfo);
  const date = todayIso();

  await openView(page, "Ledger");
  await activate(page.locator(".page-actions").getByRole("button", { name: "Add transaction" }));
  const addDialog = page.getByRole("dialog", { name: "Add transaction" });
  await enterText(addDialog.getByLabel("Date"), date);
  await enterText(addDialog.getByLabel("Amount"), "125.50");
  await enterText(addDialog.getByLabel("Description"), MANUAL_MERCHANT);
  await chooseOption(addDialog.getByLabel("Category"), { label: "Dining" });
  await enterText(addDialog.getByLabel("Account name"), "Cash Wallet");
  await activate(addDialog.getByRole("button", { name: "Add transaction", exact: true }));
  await expect(addDialog).toBeHidden();
  await waitForCloudSave(page);
  await openView(page, "Balance");
  await showWorking(page);
  await expect(balanceSpendMetric(page)).toHaveAccessibleName(/126/);

  await openView(page, "Ledger");
  let drawer = await openTransaction(page, MANUAL_MERCHANT);
  await chooseOption(drawer.getByLabel(`Category for ${MANUAL_MERCHANT}`), "food");
  await expect(drawer.getByLabel(`Category for ${MANUAL_MERCHANT}`)).toHaveValue("food");
  await activate(drawer.getByRole("button", { name: `Close ${MANUAL_MERCHANT}` }));
  await waitForCloudSave(page);

  await openView(page, "Trend");
  await expect(trendSpendMetric(page)).toContainText("126");
  await capture(page, testInfo, "trend-after-edit");

  await page.reload();
  await waitForWorkspace(page);
  await openView(page, "Ledger");
  drawer = await openTransaction(page, MANUAL_MERCHANT);
  await expect(drawer.getByLabel(`Category for ${MANUAL_MERCHANT}`)).toHaveValue("food");
  await activate(drawer.getByRole("button", { name: `Close ${MANUAL_MERCHANT}` }));

  await openView(page, "Balance");
  await showWorking(page);
  await expect(balanceSpendMetric(page)).toHaveAccessibleName(/126/);
  await openView(page, "Trend");
  await expect(trendSpendMetric(page)).toContainText("126");
  await capture(page, testInfo, "balance-and-trend-after-reload");

  await openView(page, "Ledger");
  drawer = await openTransaction(page, MANUAL_MERCHANT);
  await activate(drawer.getByRole("button", { name: "Delete transaction", exact: true }));
  const deleteDialog = page.getByRole("dialog", { name: "Delete transaction" });
  await expect(deleteDialog).toBeVisible();
  await activate(deleteDialog.getByRole("button", { name: "Delete transaction", exact: true }));
  await waitForCloudSave(page);

  await page.reload();
  await waitForWorkspace(page);
  await openView(page, "Ledger");
  await expect(page.getByText(MANUAL_MERCHANT, { exact: true })).toHaveCount(0);
  await openView(page, "Balance");
  await showWorking(page);
  await expect(page.getByRole("region", { name: "Income accounted for" })).toContainText("No activity has been measured");
  await openView(page, "Trend");
  await expect(trendSpendMetric(page)).toContainText(/0(?:[.,]00)?/);

  await assertNoSeriousAxeViolations(page);
  await capture(page, testInfo, "after-delete-and-reload");
});
