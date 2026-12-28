import { describe, expect, it } from "vitest";
import { emptyData, migrate } from "../storage/schema";
import { transitionCategorizeMerchant, transitionResetClassification, transitionTransactionClassification } from "./appDataTransitions";
import {
  cashBackLoss, cashPocket, cashPocketId, cashSources, cashToAskAbout, likelySources, openCashPockets,
  transitionCashBack, transitionCashCounted, transitionCashIn, transitionCashWasSpent, type CashPocket,
} from "./cashPockets";
import { holdingContributionAmount } from "./assets";
import { computeMonthSummary, spendTotal } from "./summary";
import { detectTransferCandidates } from "./transfers";
import type { AppData, Transaction } from "./types";

const TODAY = new Date("2026-12-28T09:00:00");
const withdrawal = (id: string, date: string, amount: number, extra: Partial<Transaction> = {}): Transaction => ({
  id, date, amount, description: "ATM CASH WITHDRAWAL", category: "uncategorized", beneficiary: { type: "unassigned" },
  account: "Savings", accountId: "savings", note: "", source: "imported", direction: "debit", kind: "expense", ...extra,
});

function household(transactions: Transaction[]): AppData {
  const data = emptyData();
  return {
    ...data,
    transactions,
    accounts: [
      { id: "savings", label: "Savings", owner: "m1", match: [], currency: "LKR" },
      { id: "other", label: "Other", owner: "m1", match: [], currency: "LKR" },
    ] as unknown as AppData["accounts"],
    settings: { ...data.settings, currency: "LKR", members: [{ id: "m1", name: "Alex", color: "#111111", portions: [] }] as unknown as AppData["settings"]["members"] },
  };
}

const pocketOf = (data: AppData, currency = "SGD"): CashPocket =>
  cashPocket(data, data.assetHoldings.find((holding) => holding.id === cashPocketId(currency))!)!;
const row = (data: AppData, id: string) => data.transactions.find((txn) => txn.id === id)!;
const spending = { category: "lifestyle", beneficiary: { type: "member", memberId: "m1" } } as const;
const exchange = (data: AppData, paid: number, received: number, sources: Transaction[], id = "x", date = "2026-12-05") =>
  transitionCashIn(data, { id, date, currency: "sgd", received, paid, sources });

describe("changing money into foreign cash", () => {
  it("is not spending, and remembers the rate really paid", () => {
    const start = household([withdrawal("w", "2026-12-04", 300_000)]);
    expect(spendTotal(start.transactions)).toBe(300_000);
    const data = exchange(start, 300_000, 1_200, start.transactions);
    expect(spendTotal(data.transactions)).toBe(0);
    expect(data.transactions).toHaveLength(1);
    expect(row(data, "w")).toMatchObject({ kind: "internal_transfer", holdingId: "cash_SGD", pocketAmount: 1_200, amount: 300_000 });
    expect(pocketOf(data)).toMatchObject({ taken: 1_200, left: 1_200, rate: 250, leftValue: 300_000 });
  });

  it("uses several withdrawals, keeps the unused part as spending, and shares out every unit", () => {
    const start = household([withdrawal("a", "2026-12-03", 100_000), withdrawal("b", "2026-12-04", 100_000), withdrawal("c", "2026-12-04", 100_000)]);
    const data = exchange(start, 250_000, 1_000.01, start.transactions);
    expect(data.transactions.map((txn) => txn.kind)).toEqual(["internal_transfer", "internal_transfer", "expense"]);
    expect(row(data, "c").investmentAmount).toBe(50_000);
    expect(spendTotal(data.transactions)).toBe(50_000);
    expect(pocketOf(data).taken).toBe(1_000.01);
    expect(pocketOf(data).leftValue).toBe(250_000);
    expect(data.transactions.map(holdingContributionAmount)).toEqual([0, 0, 0]);
  });

  it("records only what the chosen rows do not cover as cash already in hand", () => {
    const start = household([withdrawal("a", "2026-12-03", 100_000)]);
    const data = exchange(start, 140_000, 560, start.transactions);
    expect(row(data, "x")).toMatchObject({ source: "manual", account: "Cash", amount: 40_000, pocketAmount: 160, kind: "internal_transfer" });
    expect(pocketOf(data)).toMatchObject({ taken: 560, leftValue: 140_000 });
    expect(spendTotal(data.transactions)).toBe(0);
  });

  it("averages two exchanges at different rates", () => {
    const first = exchange(household([]), 250_000, 1_000, [], "x1", "2026-12-01");
    const pocket = pocketOf(exchange(first, 52_000, 200, [], "x2", "2026-12-06"));
    expect(pocket.taken).toBe(1_200);
    expect(pocket.rate).toBeCloseTo(251.6667, 3);
    expect(pocket.leftValue).toBe(302_000);
  });
});

describe("counting what is left", () => {
  it("turns only the difference into one expense, and everything paid stays accounted for to the cent", () => {
    let data = exchange(household([]), 100_000, 333.33, []);
    data = transitionCashCounted(data, pocketOf(data), { id: "c1", date: "2026-12-08", left: 200, ...spending });
    data = transitionCashCounted(data, pocketOf(data), { id: "c2", date: "2026-12-09", left: 77.77, ...spending });
    const halfway = pocketOf(data);
    expect(halfway.spentValue + halfway.leftValue).toBeCloseTo(100_000, 6);
    data = transitionCashCounted(data, pocketOf(data), { id: "c3", date: "2026-12-10", left: 0, ...spending });
    expect(pocketOf(data)).toMatchObject({ left: 0, leftValue: 0, spent: 333.33 });
    expect(Math.round(spendTotal(data.transactions) * 100)).toBe(10_000_000);
  });

  it("changes nothing when nothing was spent", () => {
    const data = exchange(household([]), 50_000, 200, []);
    expect(transitionCashCounted(data, pocketOf(data), { id: "c", date: "2026-12-08", left: 200, ...spending })).toBe(data);
  });

  it("starts afresh on the next trip at that trip's own rate", () => {
    let data = exchange(household([]), 50_000, 200, [], "x1", "2026-10-01");
    data = transitionCashCounted(data, pocketOf(data), { id: "c", date: "2026-10-05", left: 0, ...spending });
    data = exchange(data, 60_000, 200, [], "x2", "2026-12-10");
    expect(pocketOf(data)).toMatchObject({ since: "2026-12-10", taken: 200, spent: 0, rate: 300 });
  });
});

describe("changing some back", () => {
  it("counts only the loss as spending and never the returned money as income", () => {
    let data = exchange(household([]), 300_000, 1_200, []);
    const pocket = pocketOf(data);
    expect(cashBackLoss(pocket, 200, 44_000)).toBe(6_000);
    data = transitionCashBack(data, pocket, { ids: ["b", "l", "k"], date: "2026-12-12", amount: 200, received: 44_000, keptAsCash: false, ...spending });
    expect(row(data, "b")).toMatchObject({ direction: "credit", kind: "internal_transfer", pocketAmount: -200 });
    expect(spendTotal(data.transactions)).toBe(6_000);
    expect(pocketOf(data)).toMatchObject({ returned: 200, left: 1_000, leftValue: 250_000, spent: 0 });
  });

  it("leaves a gain alone, and can keep the rupees in hand", () => {
    const start = exchange(household([]), 300_000, 1_200, []);
    const data = transitionCashBack(start, pocketOf(start), { ids: ["b", "l", "k"], date: "2026-12-12", amount: 200, received: 52_000, keptAsCash: true, ...spending });
    expect(spendTotal(data.transactions)).toBe(0);
    expect(pocketOf(data, "LKR")).toMatchObject({ left: 52_000, rate: 1 });
  });
});

describe("asking about large withdrawals", () => {
  const rows = [
    withdrawal("big", "2026-12-10", 60_000), withdrawal("small", "2026-12-11", 20_000), withdrawal("old", "2026-10-10", 90_000),
    withdrawal("shop", "2026-12-12", 70_000, { description: "EXAMPLE CASH & CARRY" }),
    withdrawal("said", "2026-12-13", 80_000, { classificationLocked: true }),
  ];

  it("asks once, only about big recent cash", () => {
    const data = household(rows);
    expect(cashToAskAbout(data.transactions, "2026-11-01", "LKR").map((txn) => txn.id)).toEqual(["big"]);
    const spent = transitionCashWasSpent(data, row(data, "big"));
    expect(cashToAskAbout(spent.transactions, "2026-11-01", "LKR")).toEqual([]);
    expect(spendTotal(spent.transactions)).toBe(spendTotal(data.transactions));
  });

  it("adds a withdrawal known only from a text when it is answered", () => {
    const text = withdrawal("text_1", "2026-12-20", 60_000);
    const data = transitionCashIn(household([]), { id: "x", date: "2026-12-20", currency: "LKR", received: 60_000, paid: 60_000, sources: [text] });
    expect(data.transactions).toHaveLength(1);
    expect(pocketOf(data, "LKR")).toMatchObject({ left: 60_000 });
    expect(spendTotal(data.transactions)).toBe(0);
  });

  it("suggests the withdrawals that add up to what was paid", () => {
    const near = [withdrawal("a", "2026-12-03", 100_000), withdrawal("b", "2026-12-04", 100_000), withdrawal("bank", "2026-12-05", 180_500, { description: "FOREIGN CURRENCY SALE" }), withdrawal("card", "2026-12-05", 9_000, { description: "EXAMPLE SHOP" })];
    expect(likelySources(cashSources(near, "2026-12-05", 180_000), 180_000)).toEqual(["bank"]);
    expect(cashSources(near, "2026-12-05", 150_000).map((txn) => txn.id).sort()).toEqual(["a", "b"]);
    expect(likelySources(cashSources(near, "2026-12-05", 150_000), 150_000)).toEqual(["b", "a"]);
  });
});

describe("the rest of Mizan", () => {
  const partial = () => {
    const start = household([withdrawal("w", "2026-12-04", 150_000)]);
    return exchange(start, 120_000, 480, start.transactions);
  };

  it("keeps the exchange when a rule names the rest of the withdrawal", () => {
    const rule = { category: "food", beneficiary: { type: "member", memberId: "m1" }, kind: "expense" } as const;
    const data = transitionCategorizeMerchant(partial(), "ATM CASH WITHDRAWAL", rule);
    expect(row(data, "w")).toMatchObject({ category: "food", pocketAmount: 480, holdingId: "cash_SGD", investmentAmount: 120_000 });
    expect(spendTotal(data.transactions)).toBe(30_000);
  });

  it("takes the money out of the pocket when the row is reclassified or reset", () => {
    const changed = transitionTransactionClassification(partial(), "w", { kind: "money_lent" }).data;
    expect(cashPocket(changed, changed.assetHoldings[0]!)).toBeNull();
    const reset = transitionResetClassification(partial(), "w");
    expect(row(reset, "w").pocketAmount).toBeUndefined();
    expect(spendTotal(reset.transactions)).toBe(150_000);
  });

  it("never offers cash rows as transfers between accounts", () => {
    const start = household([withdrawal("w", "2026-12-04", 150_000), withdrawal("in", "2026-12-04", 150_000, { direction: "credit", kind: "account_credit", accountId: "other", account: "Other" })]);
    expect(detectTransferCandidates(start.transactions, start.accounts, undefined, true)).toHaveLength(1);
    const data = exchange(start, 150_000, 600, [start.transactions[0]!]);
    expect(detectTransferCandidates(data.transactions, data.accounts, undefined, true)).toHaveLength(0);
  });

  it("shows what is in hand as an asset, and nothing once it is gone", () => {
    const data = partial();
    const snapshot = computeMonthSummary(data, "2026-12", TODAY).assetSnapshot;
    expect(snapshot).toMatchObject({ totalValue: 120_000, unvaluedCount: 0 });
    expect(snapshot.rows[0]).toMatchObject({ nativeValue: 480, value: 120_000 });
    expect(openCashPockets(data, "2026-12-28", "2026-11-28")).toHaveLength(1);
    const spent = transitionCashCounted(data, pocketOf(data), { id: "c", date: "2026-12-10", left: 0, ...spending });
    expect(openCashPockets(spent, "2027-02-28", "2027-01-28")).toHaveLength(0);
    expect(computeMonthSummary(spent, "2027-01", TODAY).assetSnapshot.rows).toHaveLength(0);
  });

  it("counts answered cash once, and never stretches it over the rest of the month", () => {
    const early = new Date("2026-12-03T09:00:00");
    const lunch = withdrawal("lunch", "2026-12-02", 3_000, { description: "LUNCH" });
    const cash = withdrawal("cash", "2026-12-01", 150_000);
    const pace = 3_000 / 3 * 31;
    const asked = household([lunch, cash]);
    const spentIt = transitionCashWasSpent(asked, row(asked, "cash"));
    expect(computeMonthSummary(spentIt, "2026-12", early)).toMatchObject({ totalSpend: 153_000, projectedSpend: 150_000 + pace });
    const changed = exchange(asked, 150_000, 600, [row(asked, "cash")], "x", "2026-12-01");
    expect(computeMonthSummary(changed, "2026-12", early).projectedSpend).toBe(pace);
    const counted = transitionCashCounted(changed, pocketOf(changed), { id: "c", date: "2026-12-03", left: 200, ...spending });
    expect(computeMonthSummary(counted, "2026-12", early)).toMatchObject({ totalSpend: 103_000, projectedSpend: 100_000 + pace });
  });

  it("survives a backup, and drops a movement whose pocket is missing", () => {
    const data = partial();
    const restored = migrate(JSON.parse(JSON.stringify(data)));
    expect(row(restored, "w")).toMatchObject({ pocketAmount: 480, holdingId: "cash_SGD", investmentAmount: 120_000 });
    const broken = migrate(JSON.parse(JSON.stringify({ ...data, assetHoldings: [] })));
    expect(row(broken, "w").pocketAmount).toBeUndefined();
    expect(spendTotal(broken.transactions)).toBe(150_000);
  });
});
