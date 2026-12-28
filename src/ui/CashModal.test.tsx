import { afterEach, describe, expect, it, vi } from "vitest";
import { alertText, checkboxes, clear, click, field, hasButton, heading, show, submit, text, type } from "../../tests/fixtures/screen";
import type { CashPocket } from "../domain/cashPockets";
import type { Transaction } from "../domain/types";
import { CashCard } from "./CashCard";
import { CashModal, type CashModalProps } from "./CashModal";

afterEach(clear);

const currencyMoney = (value: number, currency: string) => `${currency} ${value.toLocaleString("en-US")}`;
const money = (value: number) => currencyMoney(value, "LKR");
const withdrawal = (id: string, date: string, amount: number): Transaction => ({
  id, date, amount, description: "ATM CASH WITHDRAWAL", category: "uncategorized", beneficiary: { type: "unassigned" },
  account: "Savings", note: "", source: "imported", direction: "debit", kind: "expense",
});
const pocket: CashPocket = {
  holding: { id: "cash_SGD", label: "SGD cash", type: "cash", currency: "SGD", owner: "joint", status: "active", valuations: [] },
  currency: "SGD", since: "2026-12-04", lastDate: "2026-12-06", taken: 1_200, spent: 0, returned: 0, left: 1_200, rate: 250, spentValue: 0, leftValue: 300_000,
};

async function open(props: Partial<CashModalProps>) {
  const calls = { onCashIn: vi.fn(), onCounted: vi.fn(), onCashBack: vi.fn(), onClose: vi.fn() };
  await show(
    <CashModal
      task={{ task: "in" }} rows={[]} members={[]} customCategories={[]} householdCurrency="LKR"
      money={money} currencyMoney={currencyMoney} today={new Date("2026-12-28T09:00:00")} {...calls} {...props}
    />,
  );
  return calls;
}

describe("CashModal", () => {
  it("starts from the withdrawal, shows the rate, and says what stays as spending", async () => {
    const source = withdrawal("w", "2026-12-12", 150_000);
    const calls = await open({ task: { task: "in", source }, rows: [source] });
    expect(field("LKR you paid").value).toBe("150000");
    await type("Currency you got", "sgd");
    await type("How much SGD", "480");
    await type("LKR you paid", "120000");
    expect(text()).toContain("That is 250.00 LKR for each SGD.");
    expect(text()).toContain("The other LKR 30,000 stays as spending.");
    await submit();
    expect(calls.onCashIn).toHaveBeenCalledWith({ date: "2026-12-12", currency: "SGD", received: 480, paid: 120_000, sources: [source] });
    expect(calls.onClose).toHaveBeenCalledOnce();
  });

  it("picks the withdrawals that add up, and lets someone change that", async () => {
    const rows = [withdrawal("a", "2026-12-10", 100_000), withdrawal("b", "2026-12-11", 100_000)];
    const calls = await open({ rows });
    await type("Currency you got", "MYR"); await type("How much MYR", "2000"); await type("LKR you paid", "150000"); await type("Date", "2026-12-12");
    expect(checkboxes().map((box) => box.checked)).toEqual([true, true]);
    await click(checkboxes()[1]!);
    expect(text()).toContain("LKR 50,000 is taken as cash you already had.");
    await submit();
    expect(calls.onCashIn.mock.calls[0]![0].sources).toHaveLength(1);
  });

  it("refuses the household's own currency", async () => {
    const calls = await open({});
    await type("Currency you got", "LKR"); await type("How much LKR", "10"); await type("LKR you paid", "10");
    await submit();
    expect(alertText()).toContain("Choose the currency you got");
    expect(calls.onCashIn).not.toHaveBeenCalled();
  });

  it("turns a count into what was spent, and refuses more than was changed", async () => {
    const calls = await open({ task: { task: "count", pocket } });
    await type("SGD you have now", "1300");
    await submit();
    expect(alertText()).toContain("Mizan only knows about SGD 1,200");
    await type("SGD you have now", "150");
    expect(text()).toContain("SGD 1,050 spent, about LKR 262,500.");
    await submit();
    expect(calls.onCounted).toHaveBeenCalledWith(pocket, expect.objectContaining({ left: 150, date: "2026-12-28", category: "lifestyle" }));
  });

  it("shows the loss before changing some back", async () => {
    const calls = await open({ task: { task: "back", pocket } });
    await type("SGD you changed", "200"); await type("LKR you got", "44000");
    expect(text()).toContain("LKR 6,000 was lost");
    await submit();
    expect(calls.onCashBack).toHaveBeenCalledWith(pocket, expect.objectContaining({ amount: 200, received: 44_000, keptAsCash: false }));
  });
});

describe("CashCard", () => {
  const card = async (ask: Transaction | null, pockets: CashPocket[], hidden = false) => {
    const calls = { onOpen: vi.fn(), onKept: vi.fn(), onSpent: vi.fn() };
    await show(<CashCard cash={{ ask, pockets, rows: [] }} householdCurrency="LKR" money={money} currencyMoney={currencyMoney} hidden={hidden} {...calls} />);
    return calls;
  };

  it("asks where a large withdrawal went and passes on each answer", async () => {
    const row = withdrawal("w", "2026-12-12", 60_000);
    const calls = await card(row, []);
    await click("Changed to foreign cash");
    await click("Spent it");
    await click("Still have it");
    expect(calls.onOpen).toHaveBeenCalledWith({ task: "in", source: row });
    expect(calls.onSpent).toHaveBeenCalledWith(row);
    expect(calls.onKept).toHaveBeenCalledWith(row);
  });

  it("shows spent, changed back and left in both currencies", async () => {
    await card(null, [{ ...pocket, spent: 850, returned: 200, left: 150, spentValue: 212_500, leftValue: 37_500 }]);
    expect(heading()).toBe("SGD 150 left of SGD 1,200.");
    expect(text()).toContain("LKR 212,500");
    expect(text()).toContain("Changed back");
    expect(hasButton("Count what's left")).toBe(true);
  });

  it("hides amounts in private mode, and stops asking once everything is accounted for", async () => {
    await show(<CashCard cash={{ ask: null, pockets: [{ ...pocket, spent: 1_200, left: 0, spentValue: 300_000, leftValue: 0 }], rows: [] }} householdCurrency="LKR" money={money} currencyMoney={currencyMoney} hidden onOpen={vi.fn()} onKept={vi.fn()} onSpent={vi.fn()} />);
    expect(text()).not.toContain("1,200");
    expect(text()).not.toContain("300,000");
    expect(hasButton("Count what's left")).toBe(false);
  });
});
