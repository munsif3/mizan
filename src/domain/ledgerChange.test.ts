import { describe, expect, it } from "vitest";
import { emptyData } from "../storage/schema";
import { transitionCategorizeMerchant, transitionDeleteRules, transitionTransactionClassification } from "./appDataTransitions";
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

describe("undoing the last ledger answer", () => {
  const food = { category: "food" as const, beneficiary: { type: "household" as const }, kind: "expense" as const };
  const transport = { ...food, category: "transport" as const };

  it("keeps an import, a typed payment and later edits to the same row", () => {
    const start = household();
    start.transactions = [{ ...row("grocer", 5_000), description: "GROCER" }, row("other", 700)];
    const sorted = transitionCategorizeMerchant(start, "GROCER", food);
    const change = changeBetween(start, sorted);
    const later: AppData = {
      ...sorted,
      transactions: [
        ...sorted.transactions.map((item) => (item.id === "grocer" ? { ...item, split: { mine: 1, of: 2 }, note: "Shared" } : item)),
        { ...row("imported", 900), description: "GROCER", category: "food" }, { ...row("typed", 1_200), source: "manual" },
      ],
      settings: { ...sorted.settings, targetSaveRate: 30 },
    };
    const undone = undoLedgerChange(later, change);
    expect(undone.merchantRules).toEqual({});
    expect(undone.transactions.map((item) => item.id)).toEqual(["grocer", "other", "imported", "typed"]);
    expect(undone.transactions[0]).toEqual({ ...start.transactions[0], split: { mine: 1, of: 2 }, note: "Shared" });
    expect(undone.settings.targetSaveRate).toBe(30);
  });

  it("puts back a replaced and a deleted rule without touching the others", () => {
    const start = { ...household(), merchantRules: { GROCER: food, CAB: transport } };
    const replaced = transitionCategorizeMerchant(start, "GROCER", transport);
    const addedSince = transitionCategorizeMerchant(replaced, "BAKERY", food);
    expect(undoLedgerChange(addedSince, changeBetween(start, replaced)).merchantRules).toEqual({ GROCER: food, CAB: transport, BAKERY: food });
    const deleted = transitionDeleteRules(start, ["CAB"]);
    expect(undoLedgerChange(deleted, changeBetween(start, deleted)).merchantRules).toEqual(start.merchantRules);
  });

  it("brings back a contribution the change removed, unless its rows are gone by now", () => {
    const start = household();
    start.settings.members.push({ id: "robin", name: "Robin", color: "#ff80b5", portions: [] });
    start.accounts = [
      { id: "bank", label: "Bank", currency: "LKR", owner: "alex", beneficiaryDefault: "review", match: [] },
      { id: "robins", label: "Robin's", currency: "LKR", owner: "robin", beneficiaryDefault: "review", match: [] },
    ];
    start.transactions = [
      { ...row("out", 500), accountId: "robins", account: "Robin's", kind: "internal_transfer" },
      { ...row("in", 500), direction: "credit", kind: "internal_transfer" },
      { ...row("loan", 900), kind: "loan_payment", category: "housing", beneficiary: { type: "household" } },
    ];
    start.sharedContributions = [{
      id: "c", allocations: [{ expenseTransactionId: "loan", amount: 500 }], transferDebitTransactionId: "out",
      transferCreditTransactionId: "in", contributorMemberId: "robin", amount: 500,
    }];
    const changed = transitionTransactionClassification(start, "loan", { kind: "expense" }).data;
    expect(changed.sharedContributions).toEqual([]);
    const change = changeBetween(start, changed);
    expect(undoLedgerChange(changed, change)).toEqual(start);
    const removed = { ...changed, transactions: changed.transactions.filter((item) => item.id !== "out") };
    expect(undoLedgerChange(removed, change).sharedContributions).toEqual([]);
  });
});
