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
    await expect(balanceConfidenceChip(page)).toBeAttached();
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
    await expect(settings.getByRole("group", { name: "Accounts" }).getByText(label, { exact: true })).toBeVisible();
  }
  await waitForCloudSave(page);
  await activate(settings.getByRole("button", { name: "Close Settings" }));
  await expect(settings).toBeHidden();
}

/**
 * Everything that runs past the screen or past the box it sits in. Android enlarges the text itself and nothing
 * else: media queries are not told, and lengths in em keep their old size. The text is scaled the same way here.
 */
async function overflowAt(page: Page, textScale: number): Promise<string[]> {
  return page.evaluate((scale) => {
    const all = [...document.body.querySelectorAll<HTMLElement>("*")];
    const style = document.createElement("style");
    style.textContent = "*,*::before,*::after{transition:none!important;animation:none!important}";
    document.head.append(style);
    document.documentElement.style.setProperty("--ql-text-scale", String(scale));
    const before = all.map((element) => element.style.cssText);
    const sizes = all.map((element) => parseFloat(getComputedStyle(element).fontSize));
    all.forEach((element, index) => element.style.setProperty("font-size", `${sizes[index]! * scale}px`, "important"));
    const restore: Array<() => void> = [];
    const keepEmLengths = (rules: CSSRuleList) => {
      for (const rule of rules) {
        if ("cssRules" in rule) keepEmLengths(rule.cssRules as CSSRuleList);
        if (!(rule instanceof CSSStyleRule)) continue;
        for (const name of [...rule.style]) {
          const value = rule.style.getPropertyValue(name);
          if (/font|spacing/.test(name) || !/\dem\b/.test(value)) continue;
          restore.push(() => rule.style.setProperty(name, value));
          rule.style.setProperty(name, value.replace(/([\d.]+)em\b/g, `calc($1em / ${scale})`));
        }
      }
    };
    for (const sheet of document.styleSheets) keepEmLengths(sheet.cssRules);
    const width = document.documentElement.clientWidth;
    const found = new Set<string>();
    const say = (what: string, element: Element) =>
      found.add(`${what}: ${element.tagName.toLowerCase()}.${element.className} "${element.textContent?.trim().slice(0, 40)}"`);
    if (document.documentElement.scrollWidth > width + 1) found.add(`page is ${document.documentElement.scrollWidth - width}px too wide`);
    const clips = (element: Element) => getComputedStyle(element).overflowX !== "visible";
    for (const element of all) {
      const css = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      if (css.visibility === "hidden" || box.width < 2 || box.height < 2 || element.closest(".sr-only")) continue;
      let parent = element.parentElement;
      while (parent && !clips(parent)) parent = parent.parentElement;
      if ((!parent || parent === document.body) && (box.right > width + 1 || box.left < -1)) say("off screen", element);
      if (clips(element) && !["SELECT", "INPUT", "TEXTAREA"].includes(element.tagName)
        && element.scrollWidth > element.clientWidth + 1 && element.textContent?.trim()) say("cut off or scrolls sideways", element);
      if (css.overflowY === "hidden" && element.scrollHeight > element.clientHeight + 2 && element.textContent?.trim()) say("cut off at the bottom", element);
      if (element.tagName !== "BUTTON" && css.backgroundColor === "rgba(0, 0, 0, 0)") continue;
      const words = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = words.nextNode(); node; node = words.nextNode()) {
        let holder = node.parentElement;
        if (!node.textContent?.trim() || holder?.closest(".sr-only")) continue;
        while (holder && holder !== element && !clips(holder)) holder = holder.parentElement;
        if (holder !== element) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        if ([...range.getClientRects()].some((line) => line.width > 1 && line.top < box.bottom && line.bottom > box.top
          && (line.right > box.right + 1.5 || line.left < box.left - 1.5))) {
          say("text past its box", element);
        }
      }
    }
    all.forEach((element, index) => { element.style.cssText = before[index]!; });
    restore.forEach((undo) => undo());
    document.documentElement.style.setProperty("--ql-text-scale", "1");
    style.remove();
    return [...found];
  }, textScale);
}

/** Balance keeps its working folded away; open it when a journey checks the figures. */
async function showWorking(page: Page): Promise<void> {
  const trigger = page.locator(".balance-view .disclosure-trigger");
  if (await trigger.getAttribute("aria-expanded") !== "true") await activate(trigger);
}

function balanceSpendMetric(page: Page): Locator {
  return page.getByRole("img", { name: /^Spent\b/ });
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
  await expect(page.locator('[title="Alex"]').first()).toBeAttached();

  await page.reload();
  await waitForWorkspace(page);
  await expect(page.getByRole("button", { name: "Balance", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.locator('[title="Alex"]').first()).toBeAttached();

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
  await activate(settings.getByRole("group", { name: "Accounts" }).getByRole("button", { name: "Edit", exact: true }));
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
  await expectHorizontalInset(booksDisclosure, booksDisclosure.locator(".spending-matrix"), 14);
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
  await expect(page.locator(".accounted-card")).toContainText(/Over the plan by.*46,293/);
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

/** Stands in for the Android app: one made-up bank account with two texts in the month that just ended. */
async function pretendPhone(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const now = new Date();
    const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const day = (value: number) =>
      `${lastMonth.getFullYear()}-${String(lastMonth.getMonth() + 1).padStart(2, "0")}-${String(value).padStart(2, "0")}`;
    const key = { bank: "Commercial", type: "account", ending: "5555" };
    const text = (id: string, date: string, cents: number, place: string) => ({
      ...key, id, at: now.getTime(), date, cents, currency: "LKR", settledCents: cents, settledCurrency: "LKR",
      direction: "out", kind: "purchase", place, pairId: null, reversesId: null,
    });
    const answers: Record<string, unknown> = {
      status: { texts: "allowed", alertFromCents: 400_000, openedFromAlert: false },
      read: {
        entries: [text("text-1", day(6), 125_050, "EXAMPLE PHARMACY"), text("text-2", day(9), 300_000, "EXAMPLE FUEL")],
        missing: [],
        accounts: [{ ...key, currency: "LKR", lastTextAt: now.getTime(), lastBalanceAt: now.getTime(), count: 2 }],
        banks: [{ bank: "Commercial", lastTextAt: now.getTime(), unreadAt: [] }],
      },
    };
    let listener: (event: { data: string }) => void = () => undefined;
    Object.assign(globalThis, {
      MizanPhone: {
        addEventListener: (_type: string, next: typeof listener) => { listener = next; },
        postMessage: (message: string) => {
          const { id, type } = JSON.parse(message) as { id: string; type: string };
          queueMicrotask(() => listener({ data: JSON.stringify({ id, ok: true, data: answers[type] ?? null }) }));
        },
      },
    });
  });
}

test("fills last month from bank texts when the household starts with no accounts", async ({ page }, testInfo) => {
  await pretendPhone(page);
  await setupSoloHousehold(page, testInfo);

  await expect(page.locator('[data-phone="month"]')).toContainText("1 account isn't matched to Mizan yet");
  await activate(page.getByRole("button", { name: "See them", exact: true }));
  const texts = page.getByRole("dialog", { name: "From your bank texts" });
  await chooseOption(texts.getByLabel("Which account is Commercial account ending 5555?"), { label: "Add as a new account" });
  await expect(texts.getByLabel("Which account is Commercial account ending 5555?")).toHaveCount(0);
  await assertNoSeriousAxeViolations(page);
  await activate(texts.getByRole("button", { name: "Close From your bank texts" }));
  await waitForCloudSave(page);
  await expect(page.locator('[data-phone="month"]')).not.toContainText("matched to Mizan");

  await activate(page.getByRole("button", { name: "Don't have one?", exact: true }));
  await activate(page.getByRole("button", { name: "Use its bank texts", exact: true }));
  await expect(page.getByText(/Added 2 rows to Commercial account ending 5555/)).toBeVisible();
  // Taken back, the month is unread again, so it asks for the same statement as before.
  await activate(page.locator(".workspace-alert").getByRole("button", { name: "Undo", exact: true }));
  await expect(page.getByText(/Not confirmed yet/)).toBeVisible();
  await activate(page.getByRole("button", { name: "Use its bank texts", exact: true }));
  await expect(page.getByText(/Added 2 rows to Commercial account ending 5555/)).toBeVisible();
  await waitForCloudSave(page);

  await page.reload();
  await waitForWorkspace(page);
  await openView(page, "Ledger");
  for (const place of ["EXAMPLE PHARMACY", "EXAMPLE FUEL"]) {
    await expect(page.getByText(place, { exact: true }).filter({ visible: true })).toHaveCount(1);
  }
});

test("steps from month to month without opening the picker", async ({ page }, testInfo) => {
  await setupSoloHousehold(page, testInfo);
  const month = page.locator(".month-trigger");
  const previous = page.getByRole("button", { name: "Previous month" });
  const next = page.getByRole("button", { name: "Next month" });
  const label = (back: number) => {
    const day = new Date(`${todayIso().slice(0, 7)}-15T00:00:00Z`);
    day.setUTCMonth(day.getUTCMonth() - back);
    return `${day.toLocaleString("en", { month: "short", timeZone: "UTC" })} ${day.getUTCFullYear()}`;
  };

  await expect(month).toHaveText(label(0));
  await expect(next).toBeDisabled();
  const arrow = (await next.boundingBox())!;
  for (let back = 1; back <= 3; back += 1) {
    await activate(previous);
    await expect(month).toHaveText(label(back));
    expect((await next.boundingBox())!.x, `the arrow moved at ${label(back)}`).toBeCloseTo(arrow.x, 0);
  }
  await activate(next);
  await expect(month).toHaveText(label(2));
  await page.screenshot({ path: testInfo.outputPath("month-arrows.png") });

  const problems: string[] = [];
  for (const width of [320, 360, 384, 820, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const [first, last] = [await previous.boundingBox(), await page.getByRole("button", { name: "Settings", exact: true }).boundingBox()];
    if (width >= 360) expect(Math.abs(first!.y - last!.y), `one row at ${width}px`).toBeLessThan(6);
    await activate(month);
    const picker = (await page.getByRole("dialog", { name: "Choose month" }).boundingBox())!;
    expect(picker.x, `picker at ${width}px`).toBeGreaterThanOrEqual(0);
    expect(picker.x + picker.width, `picker at ${width}px`).toBeLessThanOrEqual(width);
    await page.keyboard.press("Escape");
    for (const scale of [1, 1.3, 2]) {
      for (const problem of await overflowAt(page, scale)) problems.push(`${width}px, text x${scale}: ${problem}`);
    }
  }
  expect(problems).toEqual([]);
});

test("says when a change is not saved, why, and saves it on request", async ({ page }, testInfo) => {
  await setupSoloHousehold(page, testInfo);
  // What Firestore answers once the free daily allowance is gone.
  await page.route(/documents:batchGet/, (route) => route.fulfill({
    status: 429, contentType: "application/json",
    body: JSON.stringify([{ error: { code: 429, message: "Quota exceeded.", status: "RESOURCE_EXHAUSTED" } }]),
  }));
  await activate(page.getByRole("button", { name: "Settings", exact: true }));
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  await selectSettingsTab(settings, "accounts", "Accounts & rules");
  await activate(settings.getByRole("button", { name: "Add account" }));
  await enterText(settings.getByLabel("Account label"), "Everyday Checking");
  await activate(settings.getByRole("button", { name: "Save account" }));
  // Firestore tries five times before it gives up.
  await expect(settings).toContainText("free cloud allowance is used up. It starts again on", { timeout: 45_000 });
  await page.screenshot({ path: testInfo.outputPath("unsaved-change-in-settings.png") });
  await activate(settings.getByRole("button", { name: "Close Settings" }));
  const alert = page.locator(".workspace-alert").filter({ hasText: "Your last change is only on this page." });
  await expect(alert).toContainText("free cloud allowance is used up. It starts again on");
  await assertNoSeriousAxeViolations(page);
  await page.screenshot({ path: testInfo.outputPath("unsaved-change.png") });

  // Closing the page now would lose it, so the browser asks first.
  const asked = page.waitForEvent("dialog");
  await page.close({ runBeforeUnload: true });
  const question = await asked;
  expect(question.type()).toBe("beforeunload");
  await question.dismiss();

  await page.unroute(/documents:batchGet/);
  await activate(alert.getByRole("button", { name: "Try saving again" }));
  await expect(alert).toHaveCount(0, { timeout: 15_000 });
  await waitForCloudSave(page);
  await page.reload();
  await waitForWorkspace(page);
  await activate(page.getByRole("button", { name: "Settings", exact: true }));
  await expect(settings).toBeVisible();
  await selectSettingsTab(settings, "accounts", "Accounts & rules");
  await expect(settings.getByRole("group", { name: "Accounts" }).getByText("Everyday Checking", { exact: true })).toBeVisible();
});

test("reopens a large household from its packed copy", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-light", "The storage is the same on every screen.");
  const emulator = "http://127.0.0.1:8280/v1/projects/demo-mizan/databases/(default)/documents";
  const headers = { Authorization: "Bearer owner" };
  const find = async (collectionId: string, field: string, value: string) => {
    const response = await request.post(`${emulator}:runQuery`, { headers, data: { structuredQuery: {
      from: [{ collectionId, allDescendants: true }],
      where: { fieldFilter: { field: { fieldPath: field }, op: "EQUAL", value: { stringValue: value } } },
    } } });
    return (await response.json() as Array<{ document?: { name: string } }>).flatMap((item) => item.document?.name ?? []);
  };
  await setupSoloHousehold(page, testInfo);
  await addAccounts(page, [{ label: "Everyday Checking" }]);
  await openView(page, "Ledger");
  await activate(page.locator(".page-actions").getByRole("button", { name: "Import activity" }));
  await activate(page.getByRole("dialog", { name: "Import" }).getByRole("tab", { name: "CSV export" }));
  await page.locator('input[type="file"]').setInputFiles({
    name: "large.csv", mimeType: "text/csv", buffer: Buffer.from([
      "Date,Description,Debit,Credit,Account",
      ...Array.from({ length: 600 }, (_, index) => `${dayFirst(todayIso())},PACKED SHOP ${index},${100 + index}.25,,Everyday Checking`),
    ].join("\n")),
  });
  const csvDialog = page.getByRole("dialog", { name: "Import CSV" });
  await activate(csvDialog.getByRole("button", { name: /^Import 600 transactions/ }));
  await activate(csvDialog.getByRole("button", { name: "Close", exact: true }));
  await waitForCloudSave(page);

  let row = "";
  await expect.poll(async () => {
    [row = ""] = await find("transactions", "description", "PACKED SHOP 7");
    const revision = row.split("/transactions/")[0];
    return row ? (await request.get(`${emulator.split("/v1/")[0]}/v1/${revision}/pack/0`, { headers })).status() : 0;
  }, { timeout: 15_000 }).toBe(200);

  // Take the row itself away: only the packed copy still has it.
  expect((await request.delete(`${emulator.split("/v1/")[0]}/v1/${row}`, { headers })).ok()).toBe(true);
  await page.reload();
  await waitForWorkspace(page);
  await openView(page, "Ledger");
  await enterText(page.getByLabel("Search transactions"), "PACKED SHOP 7");
  await expect(page.getByText("PACKED SHOP 7", { exact: true }).first()).toBeVisible();
});

test("counts the transfers to check and lets each answer be taken back", async ({ page }, testInfo) => {
  await setupSoloHousehold(page, testInfo);
  await addAccounts(page, [{ label: "Everyday Checking" }, { label: "Savings" }]);
  await openView(page, "Ledger");
  await activate(page.locator(".page-actions").getByRole("button", { name: "Import activity" }));
  await activate(page.getByRole("dialog", { name: "Import" }).getByRole("tab", { name: "CSV export" }));
  const amounts = ["3000.00", "2000.00", "1000.00"];
  await page.locator('input[type="file"]').setInputFiles({
    name: "transfers.csv", mimeType: "text/csv", buffer: Buffer.from([
      "Date,Description,Debit,Credit,Account",
      ...amounts.flatMap((amount) => [
        `${dayFirst(todayIso())},MOVED OUT ${amount},${amount},,Everyday Checking`,
        `${dayFirst(todayIso())},MOVED IN ${amount},,${amount},Savings`,
      ]),
    ].join("\n")),
  });
  const csvDialog = page.getByRole("dialog", { name: "Import CSV" });
  await activate(csvDialog.getByRole("button", { name: /^Import 6 transactions/ }));
  await activate(csvDialog.getByRole("button", { name: "Close", exact: true }));
  await waitForCloudSave(page);

  await openView(page, "Sort");
  const card = page.locator(".sort-transfer-card");
  const heading = page.getByRole("heading", { level: 1 });
  const next = page.getByRole("button", { name: "Next question" });
  const previous = page.getByRole("button", { name: "Previous question" });
  await expect(heading).toHaveText("3 things to check");
  await expect(card).toContainText("1 of 3");
  await expect(card).toContainText("MOVED OUT 3000.00");
  await expect(previous).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath("transfers-to-check.png") });

  await activate(next);
  await activate(next);
  await expect(card).toContainText("MOVED OUT 1000.00");
  await expect(next).toBeDisabled();
  await activate(previous);
  await expect(card).toContainText("2 of 3");
  await expect(card).toContainText("MOVED OUT 2000.00");

  await activate(card.getByRole("button", { name: "No, two separate things" }));
  await expect(heading).toHaveText("2 left to check");
  await expect(card).toContainText("MOVED OUT 1000.00");
  await waitForCloudSave(page);
  await activate(card.getByRole("button", { name: "Undo last" }));
  await expect(heading).toHaveText("3 things to check");
  await expect(card).toContainText("MOVED OUT 2000.00");
  await waitForCloudSave(page);

  await page.reload();
  await waitForWorkspace(page);
  await openView(page, "Sort");
  await expect(heading).toHaveText("3 things to check");

  const problems: string[] = [];
  for (const width of [320, 384, 820, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    for (const scale of [1, 1.5, 2]) {
      for (const problem of await overflowAt(page, scale)) problems.push(`${width}px, text x${scale}: ${problem}`);
    }
  }
  expect(problems).toEqual([]);
});

test("leaves a transfer with a bank fee and a cancelled charge out of spending", async ({ page }, testInfo) => {
  await setupSoloHousehold(page, testInfo);
  await addAccounts(page, [{ label: "Everyday Checking" }, { label: "Savings" }]);
  await openView(page, "Ledger");
  await activate(page.locator(".page-actions").getByRole("button", { name: "Import activity" }));
  await activate(page.getByRole("dialog", { name: "Import" }).getByRole("tab", { name: "CSV export" }));
  const today = dayFirst(todayIso());
  await page.locator('input[type="file"]').setInputFiles({
    name: "fees.csv", mimeType: "text/csv", buffer: Buffer.from([
      "Date,Description,Debit,Credit,Account",
      `${today},HOUSE DEPOSIT SENT,75025.00,,Everyday Checking`,
      `${today},CEFTS HOUSE DEPOSIT,,75000.00,Savings`,
      `${today},HARBOUR INSURANCE,90000.00,,Everyday Checking`,
      `${today},HARBOUR INSURANCE,,90000.00,Everyday Checking`,
      `${today},HARBOUR INSURANCE 1/12,7500.00,,Everyday Checking`,
    ].join("\n")),
  });
  const csvDialog = page.getByRole("dialog", { name: "Import CSV" });
  await activate(csvDialog.getByRole("button", { name: /^Import 5 transactions/ }));
  await activate(csvDialog.getByRole("button", { name: "Close", exact: true }));
  await waitForCloudSave(page);

  await openView(page, "Sort");
  const card = page.locator(".sort-transfer-card");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("2 things to check");
  await expect(card).toContainText("more went out than came in");
  await page.screenshot({ path: testInfo.outputPath("bank-fee.png") });
  await activate(card.getByRole("button", { name: "Yes, one transfer" }));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Last one to check");
  await expect(card).toContainText("2 of 2");
  await expect(card).toContainText("Looks like a charge that was cancelled");
  await page.screenshot({ path: testInfo.outputPath("cancelled-charge.png") });
  await activate(card.getByRole("button", { name: "Yes, it was cancelled" }));
  await expect(card).toHaveCount(0);
  await expect(page.locator(".sort-checked")).toContainText("That was the last one. All 2 are checked.");
  await waitForCloudSave(page);
  await page.screenshot({ path: testInfo.outputPath("last-one-answered.png") });

  await page.reload();
  await waitForWorkspace(page);
  await openView(page, "Ledger");
  const ledger = page.locator(".transactions-page, main").first();
  await expect(ledger).toContainText(/7,500(\.00)? spent in 5 rows/);
  await expect(ledger.getByText("Cancelled charge").locator("visible=true")).toHaveCount(2);
  await page.screenshot({ path: testInfo.outputPath("ledger-after.png") });
});

test("recognises rent and a changing bill paid to the same account", async ({ page }, testInfo) => {
  await setupSoloHousehold(page, testInfo);
  await addAccounts(page, [{ label: "Everyday Checking" }]);
  await openView(page, "Ledger");
  await activate(page.locator(".page-actions").getByRole("button", { name: "Import activity" }));
  await activate(page.getByRole("dialog", { name: "Import" }).getByRole("tab", { name: "CSV export" }));
  const today = dayFirst(todayIso());
  await page.locator('input[type="file"]').setInputFiles({
    name: "bills.csv", mimeType: "text/csv", buffer: Buffer.from([
      "Date,Description,Amount,Account",
      `${today},TRANSFER HARBOUR HOMES 01,1000.00,Everyday Checking`,
      `${today},TRANSFER HARBOUR HOMES 01,310.00,Everyday Checking`,
    ].join("\n")),
  });
  const csvDialog = page.getByRole("dialog", { name: "Import CSV" });
  await activate(csvDialog.getByRole("button", { name: /^Import 2 transactions/ }));
  await activate(csvDialog.getByRole("button", { name: "Close", exact: true }));
  await waitForCloudSave(page);

  await activate(page.getByRole("button", { name: "Settings", exact: true }));
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  await selectSettingsTab(settings, "budget", "Budget");
  for (const bill of [
    { name: "Rent", amount: "1000", varies: false },
    { name: "Electricity", amount: "200", varies: true },
  ]) {
    await activate(settings.getByRole("button", { name: "Add commitment" }));
    await enterText(settings.getByLabel("Commitment name"), bill.name);
    await enterText(settings.getByLabel(`Amount for ${bill.name}`), bill.amount);
    if (bill.varies) await settings.getByRole("checkbox", { name: /The amount changes each time/ }).check();
    await activate(settings.getByText("Match imported payments", { exact: true }));
    await enterText(settings.getByLabel(`Merchant match for ${bill.name}`), "HARBOUR HOMES");
    await expect(settings).toContainText("1 ledger row will change");
    if (bill.varies) await page.screenshot({ path: testInfo.outputPath("changing-bill.png") });
    await activate(settings.getByRole("button", { name: "Save commitment" }));
    await activate(page.getByRole("button", { name: "Apply match" }));
    await expect(settings.locator(".fixed-cost-card").filter({ hasText: bill.name })).toBeVisible();
  }
  await activate(settings.getByRole("button", { name: "Close Settings" }));
  await waitForCloudSave(page);

  await page.reload();
  await waitForWorkspace(page);
  await activate(page.getByRole("button", { name: "Settings", exact: true }));
  await expect(settings).toBeVisible();
  await selectSettingsTab(settings, "budget", "Budget");
  await expect(settings.locator(".fixed-cost-card").filter({ hasText: "Electricity" })).toContainText(/about 200 /);
  await expect(settings.locator(".fixed-cost-card").filter({ hasText: "Rent" })).not.toContainText("about");
  await activate(settings.getByRole("button", { name: "Close Settings" }));
  await openView(page, "Ledger");
  await expect(page.locator(".transactions-page, main").first()).toContainText(/1,310(\.00)? spent in 2 rows/);
});

test("judges a month only once it is sorted, and keeps roof work apart from the promise", async ({ page }, testInfo) => {
  await setupSoloHousehold(page, testInfo);
  await addAccounts(page, [{ label: "Everyday Checking" }]);
  const now = new Date();
  const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 10);
  const date = `10/${String(lastMonth.getMonth() + 1).padStart(2, "0")}/${lastMonth.getFullYear()}`;
  await openView(page, "Ledger");
  await activate(page.locator(".page-actions").getByRole("button", { name: "Import activity" }));
  await activate(page.getByRole("dialog", { name: "Import" }).getByRole("tab", { name: "CSV export" }));
  await page.locator('input[type="file"]').setInputFiles({
    name: "roof.csv", mimeType: "text/csv", buffer: Buffer.from([
      "Date,Description,Amount,Account",
      `${date},CORNER TABLE,3000.00,Everyday Checking`,
      `${date},TILES AND BEAMS,2500.00,Everyday Checking`,
      `${date},FROM ROBIN,-1500.00,Everyday Checking`,
    ].join("\n")),
  });
  const csvDialog = page.getByRole("dialog", { name: "Import CSV" });
  await activate(csvDialog.getByRole("button", { name: /^Import 3 transactions/ }));
  await activate(csvDialog.getByRole("button", { name: "Close", exact: true }));
  await waitForCloudSave(page);

  // Balance opens on the month that needs reading, which may already be this one.
  const showLastMonth = async () => {
    const headline = page.locator(".balance-instrument h1");
    await expect(headline).toBeVisible();
    if (await headline.getByText("hasn't been measured yet").count()) await activate(page.getByRole("button", { name: "Previous month", exact: true }));
  };
  await openView(page, "Balance");
  await showLastMonth();
  const headline = page.locator(".balance-instrument h1");
  await expect(headline).toContainText("Not known yet");
  await expect(page.locator(".balance-unknowns")).toContainText("5,500");
  await assertNoSeriousAxeViolations(page);
  await capture(page, testInfo, "not-known-yet");
  await openView(page, "Trend");
  await expect(page.locator(".history-bar.unknown")).toHaveCount(1);
  await capture(page, testInfo, "trend-not-known-yet");

  await activate(page.getByRole("button", { name: "Settings", exact: true }));
  const settings = page.getByRole("dialog", { name: "Settings" });
  await selectSettingsTab(settings, "categories", "Categories & people");
  await activate(settings.getByRole("button", { name: "Add category" }));
  await enterText(settings.getByLabel("New category name"), "Roof work");
  await settings.getByRole("checkbox", { name: "Keep apart from the promise" }).check();
  await capture(page, testInfo, "keep-apart-setting");
  await activate(settings.getByRole("button", { name: "Close Settings" }));
  await waitForCloudSave(page);

  await openView(page, "Ledger");
  for (const [description, control, option] of [
    ["CORNER TABLE", "Category for CORNER TABLE", "Dining"],
    ["TILES AND BEAMS", "Category for TILES AND BEAMS", "Roof work"],
    ["FROM ROBIN", "Given for: FROM ROBIN", "Given for Roof work"],
  ] as const) {
    const drawer = await openTransaction(page, description);
    await chooseOption(drawer.getByLabel(control), { label: option });
    await activate(drawer.getByRole("button", { name: `Close ${description}` }));
  }
  await waitForCloudSave(page);
  await page.reload();
  await waitForWorkspace(page);

  await openView(page, "Balance");
  await showLastMonth();
  await expect(headline).toContainText(/750(\.00)?\s*ahead of your promise/);
  await expect(page.locator(".balance-unknowns")).toHaveCount(0);
  const figures = page.locator(".balance-apart-card .apart-figures");
  await expect(figures).toContainText(/Paid so far\D*2,500.*Given for it\D*1,500.*Paid by you\D*1,000/);
  await assertNoSeriousAxeViolations(page);
  await capture(page, testInfo, "kept-apart");
  if (testInfo.project.name === "mobile-light") {
    for (const width of [320, 384]) {
      await page.setViewportSize({ width, height: 800 });
      for (const scale of [1, 1.5, 2]) expect(await overflowAt(page, scale)).toEqual([]);
    }
  }
  await openView(page, "Trend");
  await expect(page.locator(".history-bar.unknown")).toHaveCount(0);
  await expect(page.locator(".history-apart .apart-figures")).toContainText(/Paid by you\D*1,000/);
  await assertNoSeriousAxeViolations(page);
  await capture(page, testInfo, "trend-kept-apart");
});

test("fits every screen width with the phone's text enlarged", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("mobile-light"), "The widths are set here, so one project is enough.");
  await setupSoloHousehold(page, testInfo);
  await addAccounts(page, [{ label: "Everyday Checking With A Long Name" }, { label: "Savings" }]);
  await openView(page, "Ledger");
  await activate(page.locator(".page-actions").getByRole("button", { name: "Import activity" }));
  await activate(page.getByRole("dialog", { name: "Import" }).getByRole("tab", { name: "CSV export" }));
  await page.locator('input[type="file"]').setInputFiles({
    name: "long.csv", mimeType: "text/csv", buffer: Buffer.from([
      "Date,Description,Amount,Account",
      `${dayFirst(todayIso())},SUPERCALIFRAGILISTICMERCHANT LANKA (PVT) LTD,1234567.89,Everyday Checking With A Long Name`,
      `${dayFirst(todayIso())},${IMPORTED_MERCHANT},42.75,Everyday Checking With A Long Name`,
    ].join("\n")),
  });
  const csvDialog = page.getByRole("dialog", { name: "Import CSV" });
  await activate(csvDialog.getByRole("button", { name: /^Import 2 transactions/ }));
  await activate(csvDialog.getByRole("button", { name: "Close", exact: true }));
  await waitForCloudSave(page);

  const problems: string[] = [];
  const check = async (screen: string, width: number) => {
    for (const scale of [1, 1.3, 1.5, 2]) {
      for (const problem of await overflowAt(page, scale)) problems.push(`${screen} at ${width}px, text x${scale}: ${problem}`);
    }
  };
  for (const [width, height] of [[320, 640], [384, 832], [600, 960], [820, 380], [1280, 800]] as const) {
    await page.setViewportSize({ width, height });
    await openView(page, "Balance");
    await showWorking(page);
    await check("Balance", width);
    await activate(page.getByRole("button", { name: "Open the books", exact: true }));
    for (const section of await page.locator(".books-filter").all()) {
      await activate(section);
      await check(`Books ${await section.textContent()}`, width);
    }
    await activate(page.locator(".books-back"));
    await openView(page, "Sort");
    await check("Sort", width);
    await openView(page, "Trend");
    await check("Trend", width);
    await openView(page, "Ledger");
    await activate(page.getByRole("button", { name: /^Filters/ }));
    await check("Ledger", width);
    await activate(page.locator(".page-actions").getByRole("button", { name: "Add transaction" }));
    await check("Add transaction", width);
    await page.keyboard.press("Escape");
    await activate(page.getByRole("button", { name: "Settings", exact: true }));
    await check("Settings", width);
    await page.keyboard.press("Escape");
  }
  expect(problems).toEqual([]);

  // The check itself has to be able to fail.
  await page.setViewportSize({ width: 320, height: 640 });
  await page.evaluate(() => {
    document.querySelector(".page-actions button")!.append(" and a label far too long for one phone line".replaceAll(" ", "\u00a0"));
  });
  expect(await overflowAt(page, 1)).not.toEqual([]);
});

test.describe("the offline copy", () => {
  // Windows Hello and its kind refuse a bare IP address, so these open Mizan by name.
  test.use({ baseURL: "http://localhost:5274" });
  test.beforeEach(({ page: _page }, testInfo) => {
    test.skip(!["desktop-light", "mobile-dark"].includes(testInfo.project.name), "One wide light screen and one narrow dark one.");
  });

  /** A narrow screen lists payments in place of the table, which stays in the page unseen. */
  const shown = (page: Page, text: string) => page.getByText(text).filter({ visible: true }).first();
  const CLOUD = /:(8280|9299)\//;
  const cutOff = (page: Page) => page.route(CLOUD, (route) => route.abort("internetdisconnected"));
  const reconnect = (page: Page) => page.unroute(CLOUD);

  /** A computer whose own lock answers, without ever touching the real one this test runs on. */
  async function withOwnLock(page: Page) {
    const session = await page.context().newCDPSession(page);
    await session.send("WebAuthn.enable");
    await session.send("WebAuthn.addVirtualAuthenticator", { options: {
      protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true,
    } });
  }

  /** The person closes the first prompt after the next load. */
  const closeFirstPrompt = (page: Page) => page.addInitScript(() => {
    const ask = navigator.credentials.get.bind(navigator.credentials);
    navigator.credentials.get = (options) => {
      if (sessionStorage.getItem("closed-once")) return ask(options);
      sessionStorage.setItem("closed-once", "yes");
      return Promise.reject(new DOMException("", "NotAllowedError"));
    };
  });

  const withoutOwnLock = (page: Page) => page.addInitScript(() => {
    PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = () => Promise.resolve(false);
  });

  async function openSyncSettings(page: Page): Promise<Locator> {
    await activate(page.getByRole("button", { name: "Settings", exact: true }));
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect(settings).toBeVisible();
    await selectSettingsTab(settings, "sync", "Sync & backup");
    return settings;
  }

  async function addPayment(page: Page, description: string, amount: string) {
    await openView(page, "Ledger");
    await activate(page.locator(".page-actions").getByRole("button", { name: "Add transaction" }));
    const dialog = page.getByRole("dialog", { name: "Add transaction" });
    await enterText(dialog.getByLabel("Date"), todayIso());
    await enterText(dialog.getByLabel("Amount"), amount);
    await enterText(dialog.getByLabel("Description"), description);
    await chooseOption(dialog.getByLabel("Category"), { label: "Dining" });
    await enterText(dialog.getByLabel("Account name"), "Cash Wallet");
    await activate(dialog.getByRole("button", { name: "Add transaction", exact: true }));
    await expect(dialog).toBeHidden();
  }

  async function categorize(page: Page, description: string, category: string) {
    await openView(page, "Ledger");
    const drawer = await openTransaction(page, description);
    await chooseOption(drawer.getByLabel(`Category for ${description}`), category);
    await activate(drawer.getByRole("button", { name: `Close ${description}` }));
  }

  async function signInAgain(page: Page, testInfo: TestInfo) {
    await page.waitForFunction(() => "__mizanEmulatorSignIn" in globalThis);
    await page.evaluate((email) =>
      (globalThis as unknown as { __mizanEmulatorSignIn: (email: string) => Promise<void> }).__mizanEmulatorSignIn(email), testIdentity(testInfo));
  }

  /** Everything the browser has stored for Mizan, as text. */
  const storedText = (page: Page) => page.evaluate(async () => {
    const read = <T,>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const text: string[] = [JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })];
    for (const { name } of await indexedDB.databases()) {
      const database = await read(indexedDB.open(name!));
      for (const store of database.objectStoreNames) {
        for (const value of await read(database.transaction(store).objectStore(store).getAll())) {
          text.push(JSON.stringify(value, (_key, item: unknown) =>
            (ArrayBuffer.isView(item) ? new TextDecoder("latin1").decode(item) : item)));
        }
      }
      database.close();
    }
    return text.join("\n");
  });

  const offlineNote = (page: Page) => page.locator(".workspace-alert").filter({ hasText: "The cloud is not answering." });

  test("opens, takes changes and survives a reload without the cloud, then catches up", async ({ page, browser }, testInfo) => {
    await withOwnLock(page);
    await setupSoloHousehold(page, testInfo);
    await addPayment(page, "BEFORE THE TRIP", "111");
    await waitForCloudSave(page);

    let settings = await openSyncSettings(page);
    const card = settings.locator("#settings-section-offline");
    await expect(card).toContainText("Off on this device");
    await activate(card.getByRole("button", { name: "Turn on" }));
    await expect(card).toContainText("On, opens with");
    await assertNoSeriousAxeViolations(page);
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("offline-copy-on.png") });
    await activate(settings.getByRole("button", { name: "Close Settings" }));

    await cutOff(page);
    await closeFirstPrompt(page);
    await page.reload();
    const unlock = page.getByRole("button", { name: "Unlock", exact: true });
    await expect(page.getByRole("heading", { name: "Mizan is locked" })).toBeVisible();
    await expect(unlock).toBeEnabled({ timeout: 30_000 });
    await expect(page.locator("body")).not.toContainText("BEFORE THE TRIP");
    await assertNoSeriousAxeViolations(page);
    await page.screenshot({ path: testInfo.outputPath("locked.png") });
    await activate(unlock);

    await openView(page, "Ledger");
    await expect(shown(page, "BEFORE THE TRIP")).toBeVisible();
    await expect(offlineNote(page)).toContainText("Showing your copy from", { timeout: 30_000 });
    await addPayment(page, "WHILE AWAY", "222");
    await expect(offlineNote(page)).toContainText("kept on this device", { timeout: 60_000 });
    await assertNoSeriousAxeViolations(page);
    await page.screenshot({ path: testInfo.outputPath("offline-with-a-change.png") });

    const stored = await storedText(page);
    expect(stored).toContain("wrapped");
    for (const secret of ["BEFORE THE TRIP", "WHILE AWAY", "Cash Wallet", "Alex"]) expect(stored).not.toContain(secret);

    // Opens by itself this time: the lock answers as soon as it is asked.
    await page.reload();
    await openView(page, "Ledger");
    await expect(shown(page, "WHILE AWAY")).toBeVisible();

    await reconnect(page);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(syncChip(page)).toHaveText("Synced", { timeout: 60_000 });
    await expect(offlineNote(page)).toHaveCount(0);

    const other = await browser.newContext({ baseURL: "http://127.0.0.1:5274" });
    const elsewhere = await other.newPage();
    await elsewhere.goto("/");
    await signInAgain(elsewhere, testInfo);
    await waitForWorkspace(elsewhere);
    await openView(elsewhere, "Ledger");
    await expect(shown(elsewhere, "WHILE AWAY")).toBeVisible();

    // Now both change the same payment while apart, and each adds one of their own.
    await cutOff(page);
    await page.reload();
    await waitForWorkspaceOffline(page);
    await categorize(page, "WHILE AWAY", "food");
    await addPayment(page, "ONLY HERE", "333");
    await expect(offlineNote(page)).toContainText("kept on this device", { timeout: 60_000 });
    await categorize(elsewhere, "WHILE AWAY", "transport");
    await waitForCloudSave(elsewhere);
    await addPayment(elsewhere, "ONLY THERE", "444");
    await waitForCloudSave(elsewhere);
    await reconnect(page);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    const question = page.getByRole("dialog", { name: "The same payment was changed twice" });
    await expect(question).toBeVisible({ timeout: 60_000 });
    await expect(question).toContainText("WHILE AWAY");
    await expect(question).not.toContainText("ONLY");
    await assertNoSeriousAxeViolations(page);
    await page.screenshot({ path: testInfo.outputPath("changed-twice.png") });
    await activate(question.getByRole("button", { name: "Keep mine" }));
    await expect(syncChip(page)).toHaveText("Synced", { timeout: 30_000 });
    for (const [where, name] of [[page, "here"], [elsewhere, "elsewhere"]] as const) {
      for (const description of ["BEFORE THE TRIP", "WHILE AWAY", "ONLY HERE", "ONLY THERE"]) {
        await expect(shown(where, description), `${description}, ${name}`).toBeVisible({ timeout: 20_000 });
      }
    }
    const drawer = await openTransaction(elsewhere, "WHILE AWAY");
    await expect(drawer.getByLabel("Category for WHILE AWAY")).toHaveValue("food");
    await other.close();

    settings = await openSyncSettings(page);
    await activate(settings.locator("#settings-section-offline").getByRole("button", { name: "Turn off" }));
    await activate(page.getByRole("dialog", { name: "Turn off the offline copy?" }).getByRole("button", { name: "Turn off", exact: true }));
    await expect(settings.locator("#settings-section-offline")).toContainText("Off on this device");
    expect(await storedText(page)).not.toContain("wrapped");
    await page.reload();
    await waitForWorkspace(page);
  });

  test("locks with four words, in one tab at a time, and can be given up", async ({ page }, testInfo) => {
    await withoutOwnLock(page);
    await setupSoloHousehold(page, testInfo);
    await addPayment(page, "SAVED IN THE CLOUD", "111");
    await waitForCloudSave(page);
    const settings = await openSyncSettings(page);
    const card = settings.locator("#settings-section-offline");
    await activate(card.getByRole("button", { name: "Turn on" }));
    const dialog = page.getByRole("dialog", { name: "Your four words" });
    const words = (await dialog.locator(".offline-words").textContent())!;
    expect(words).toMatch(/^[a-z]{5}( [a-z]{5}){3}$/);
    await assertNoSeriousAxeViolations(page);
    await page.screenshot({ path: testInfo.outputPath("four-words.png") });
    await activate(dialog.getByRole("button", { name: "I wrote them down" }));
    await enterText(dialog.getByLabel("Type the four words"), "wrong wrong wrong wrong");
    await activate(dialog.getByRole("button", { name: "Turn on" }));
    await expect(dialog.getByRole("alert")).toContainText("not the same words");
    await enterText(dialog.getByLabel("Type the four words"), words.toUpperCase());
    await activate(dialog.getByRole("button", { name: "Turn on" }));
    await expect(card).toContainText("On, opens with your four words");
    const stored = await storedText(page);
    expect(stored).not.toContain(words);
    expect(stored).not.toContain(words.replaceAll(" ", ""));

    // A second tab may not write over the first one's changes.
    const second = await page.context().newPage();
    await second.goto("/");
    await enterText(second.getByLabel("Your four words"), words);
    await activate(second.getByRole("button", { name: "Unlock", exact: true }));
    await expect(second.getByRole("alert")).toContainText("already open in another tab");
    await second.close();

    await activate(card.getByRole("button", { name: "Lock now" }));
    await expect(page.getByRole("heading", { name: "Mizan is locked" })).toBeVisible();
    await enterText(page.getByLabel("Your four words"), "babab babab babab babab");
    await activate(page.getByRole("button", { name: "Unlock", exact: true }));
    await expect(page.getByRole("alert")).toContainText("do not match");
    await activate(page.getByRole("button", { name: "Can’t unlock?" }));
    await assertNoSeriousAxeViolations(page);
    await activate(page.getByRole("button", { name: "Remove and sign out" }));
    await expect(page.getByRole("heading", { name: "Sign in to continue" })).toBeVisible();
    expect(await storedText(page)).not.toContain("wrapped");

    await signInAgain(page, testInfo);
    await waitForWorkspace(page);
    await openView(page, "Ledger");
    await expect(shown(page, "SAVED IN THE CLOUD")).toBeVisible();
  });
});

async function waitForWorkspaceOffline(page: Page): Promise<void> {
  await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
}
