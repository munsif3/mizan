import { describe, expect, it } from "vitest";
import { emptyData } from "../storage/schema";
import { cashPocket, cashPocketId, transitionCashBack, transitionCashCounted, transitionCashIn, transitionCashWasSpent, type CashPocket } from "./cashPockets";
import { changeBetween, undoLedgerChange } from "./ledgerChange";
import type { AppData, Transaction } from "./types";

const row = (id: string, amount: number): Transaction => ({
  id, date: "2031-03-05", description: "ATM CASH WITHDRAWAL", amount, category: "uncategorized", beneficiary: { type: "unassigned" },
  account: "Bank", accountId: "bank", note: "", source: "imported", direction: "debit", kind: "expense",
});
function household(): AppData {
  const data = emptyData();
  data.settings.currency = "LKR";
  data.settings.members = [{ id: "alex", name: "Alex", color: "#5b8cff", portions: [] }];
  data.transactions = [row("w", 60_000), row("other", 700)];
  return data;
}
const pocketOf = (data: AppData): CashPocket => cashPocket(data, data.assetHoldings.find((item) => item.id === cashPocketId("SGD"))!)!;
const spending = { category: "lifestyle" as const, beneficiary: { type: "household" as const } };

describe("taking one answer back", () => {
  const start = household();
  const changed = transitionCashIn(start, { id: "in", date: "2031-03-05", currency: "SGD", received: 240, paid: 60_000, sources: [start.transactions[0]!] });
  const actions: [string, AppData, (data: AppData) => AppData][] = [
    ["an exchange", start, () => changed],
    ["a count", changed, (data) => transitionCashCounted(data, pocketOf(data), { id: "count", date: "2031-03-09", left: 40, ...spending })],
    ["changing some back", changed, (data) => transitionCashBack(data, pocketOf(data), { ids: ["back", "loss", "kept"], date: "2031-03-09", amount: 50, received: 11_000, keptAsCash: true, ...spending })],
    ["spent it", start, (data) => transitionCashWasSpent(data, data.transactions[0]!)],
  ];

  it.each(actions)("restores the ledger after %s", (_name, before, apply) => {
    const after = apply(before);
    expect(after).not.toEqual(before);
    expect(undoLedgerChange(after, changeBetween(before, after))).toEqual(before);
  });

  it("works on data reloaded from the cloud, and leaves everything added since alone", () => {
    const change = changeBetween(start, changed);
    const reloaded: AppData = JSON.parse(JSON.stringify(changed));
    reloaded.transactions.push(row("imported-later", 42.75));
    reloaded.settings.targetSaveRate = 0.4;
    const undone = undoLedgerChange(reloaded, change);
    expect(undone.transactions.map((item) => item.id).sort()).toEqual(["imported-later", "other", "w"]);
    expect(undone.transactions.find((item) => item.id === "w")).toEqual(start.transactions[0]);
    expect(undone.assetHoldings).toEqual([]);
    expect(undone.settings.targetSaveRate).toBe(0.4);
  });

  it("does not bring back something deleted since", () => {
    const later = { ...changed, transactions: changed.transactions.filter((item) => item.id !== "w") };
    expect(undoLedgerChange(later, changeBetween(start, changed)).transactions.map((item) => item.id)).toEqual(["other"]);
  });
});
