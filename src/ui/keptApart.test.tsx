import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clear, click, field, show, text as rawText, type } from "../../tests/fixtures/screen";
import { computeMonthSummary } from "../domain/summary";
import type { AppData, Transaction } from "../domain/types";
import { emptyData } from "../storage/schema";
import { BalanceView } from "./BalanceView";
import { BooksView } from "./BooksView";
import { MonthlyReceipt } from "./MonthlyReceipt";
import { TransactionsView, type LedgerFilters } from "./TransactionsView";

afterEach(clear);

const text = () => rawText().replace(/\s/g, " ");

const row = (id: string, amount: number, extra: Partial<Transaction> = {}): Transaction => ({
  id, date: "2031-03-05", description: id.toUpperCase(), amount, category: "food", beneficiary: { type: "household" },
  account: "Alex bank", accountId: "alex-bank", note: "", source: "imported", direction: "debit", kind: "expense", ...extra,
});
const credit = { direction: "credit", kind: "account_credit", category: "uncategorized", beneficiary: { type: "unassigned" } } as const;

function household(...transactions: Transaction[]): AppData {
  const data = emptyData();
  data.settings.currency = "LKR";
  data.settings.targetSaveRate = 25;
  data.settings.members = [
    { id: "alex", name: "Alex", color: "#5b8cff", portions: [{ id: "pay", label: "Pay", amount: 100_000, currency: "LKR", taxRate: 0, taxWithheld: true, window: null, schedule: { frequency: "monthly" }, budgetTreatment: "ordinary" }] },
    { id: "robin", name: "Robin", color: "#ff80b5", portions: [] },
  ];
  data.settings.customCategories = [{ id: "roof", label: "Roof work", color: "#111111", apart: true }];
  data.accounts = [
    { id: "alex-bank", label: "Alex bank", owner: "alex", beneficiaryDefault: "review", match: [] },
    { id: "robin-bank", label: "Robin bank", owner: "robin", beneficiaryDefault: "review", match: [] },
  ];
  data.transactions = transactions;
  return data;
}
const money = (value: number) => `LKR ${value}`;
const props = (data: AppData) => ({
  summary: computeMonthSummary(data, "2031-03", new Date(2031, 3, 20)), accounts: data.accounts, members: data.settings.members, money,
  onOpenSettings: vi.fn(), onOpenImport: vi.fn(), onReviewQueue: vi.fn(), onConfirmIncome: vi.fn(),
});
const balance = async (data: AppData, hidden = false) => {
  const given = props(data);
  await show(<BalanceView {...given} financialValuesHidden={hidden} onOpenBooks={vi.fn()} />);
  return given;
};

describe("a month Balance cannot judge", () => {
  const data = () => household(row("food", 90_000), row("mystery", 10_000, { category: "uncategorized" }), row("salary", 200_000, { ...credit, accountId: "robin-bank" }));

  it("says what is missing and opens the place to add it", async () => {
    const given = await balance(data());
    expect(text()).toContain("Not known yet whether March kept your promise");
    expect(text()).toContain("Robin's pay isn't in Mizan yet.");
    expect(text()).toContain("LKR 10000 isn't sorted yet.");
    expect(text()).not.toContain("short of your promise");
    expect(text()).not.toContain("Over the plan");
    await click("Add it");
    expect(given.onOpenSettings).toHaveBeenCalledWith({ tab: "household", section: "income" });
    await click("Sort it");
    expect(given.onReviewQueue).toHaveBeenCalledOnce();
  });

  it("says nothing extra once the month can be judged", async () => {
    await balance(household(row("food", 90_000)));
    expect(text()).toContain("LKR 15000 short of your promise");
    expect(text()).not.toContain("in Mizan yet");
  });

  it("closes without claiming what was saved", async () => {
    await show(<MonthlyReceipt month="2031-03" saved={null} saveRate={-40} sortedCount={0} provisionalReason="" committedMonthlySavings={0} nextDate={null} money={money} percent={(value) => `${value}%`} onBack={vi.fn()} />);
    expect(text()).toContain("SavedNot known yet");
    expect(text()).not.toContain("40");
  });
});

describe("an undertaking kept apart", () => {
  const data = () => household(
    row("food", 60_000), row("tiles", 400_000, { category: "custom:roof" }),
    row("labour", 100_000, { category: "custom:roof", date: "2031-02-10" }), row("gift", 350_000, { ...credit, category: "custom:roof" }),
  );

  it("has its own card, and leaves the promise to ordinary spending", async () => {
    await balance(data());
    expect(text()).toContain("LKR 15000 ahead of your promise");
    const card = document.querySelector(".balance-apart-card")?.textContent;
    expect(card).toBe("Kept apart from your promiseRoof workLKR 400000 paid, LKR 350000 given to you for it in March."
      + "Paid so farLKR 500000Given for itLKR 350000Paid by youLKR 150000");
    await click(document.querySelector<HTMLElement>(".balance-view .disclosure-trigger")!);
    expect([...document.querySelectorAll(".accounted-bar [role=img]")].map((part) => part.getAttribute("aria-label")))
      .toEqual(["Spent: LKR 60000", "Saved: LKR 40000"]);
    await balance(data(), true);
    expect(text()).not.toMatch(/[1-9]\d{4}/);
    await balance(household(row("food", 60_000)));
    expect(document.querySelector(".balance-apart-card")).toBeNull();
  });

  it("explains in Books why the recorded total is higher", async () => {
    await show(<BooksView {...props(data())} onBack={vi.fn()} />);
    expect(text()).toContain("Roof work is kept apart from your promise");
  });

  it("lets a credit be marked as given for it, and only a credit", async () => {
    const onSetCategory = vi.fn();
    const ledger = data();
    ledger.transactions.push(row("salary", 100_000, credit));
    function Ledger({ apart = true }: { apart?: boolean }) {
      const [filters, setFilters] = useState<LedgerFilters>({ category: "all", beneficiary: "all", payer: "all" });
      return <TransactionsView
        summary={computeMonthSummary(ledger, "2031-03", new Date(2031, 3, 20))} members={ledger.settings.members} accounts={ledger.accounts}
        customCategories={apart ? ledger.settings.customCategories : []} counterparties={[]} filters={filters} onFiltersChange={setFilters}
        money={money} transactionMoney={(_txn, value) => money(value)} onSetCategory={onSetCategory} onSetBeneficiary={vi.fn()} onSetKind={vi.fn()}
        onSetCounterparty={vi.fn()} onSetAccount={vi.fn()} onRememberMerchant={vi.fn()} onResetClassification={vi.fn()} onSplit={vi.fn()} onRemove={vi.fn()}
      />;
    }
    const openRow = (name: string) => click([...document.querySelectorAll<HTMLElement>(".transaction-open-button")].find((item) => item.textContent?.includes(name))!);
    await show(<Ledger />);
    expect(text()).toContain("Given for Roof work");
    await openRow("SALARY");
    expect(field("Given for: SALARY").value).toBe("uncategorized");
    await type("Given for: SALARY", "custom:roof");
    expect(onSetCategory).toHaveBeenCalledWith("salary", "custom:roof");
    await show(<Ledger />);
    await openRow("TILES");
    expect(() => field("Given for: TILES")).toThrow();
    await show(<Ledger apart={false} />);
    await openRow("SALARY");
    expect(() => field("Given for: SALARY")).toThrow();
  });
});
