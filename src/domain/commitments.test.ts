import { describe, expect, it } from "vitest";
import { emptyData } from "../storage/schema";
import { transitionCategorizeMerchant, transitionFixedCosts, transitionTransactionClassification } from "./appDataTransitions";
import { applyCommitments, commitmentExpectedAmount, commitmentMatchedTransactions } from "./commitments";
import { computeMonthSummary } from "./summary";
import type { AssetHolding, FixedCost, Transaction } from "./types";

const HOLDING: AssetHolding = {
  id: "union-policy",
  label: "Union Assurance annual hold",
  type: "insurance_policy",
  currency: "LKR",
  owner: "unassigned",
  status: "active",
  valuations: [],
};

const POLICY: FixedCost = {
  id: "union",
  label: "Union Assurance policy",
  amount: 90_000,
  kind: "investment_transfer",
  category: "uncategorized",
  beneficiary: { type: "unassigned" },
  from: "2026-02",
  until: "2027-01",
  totalAmount: 1_080_003,
  merchantMatch: ["UNION ASSURANCE LIMITED INST"],
  holdingId: HOLDING.id,
};

function payment(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: "payment",
    date: "2026-07-15",
    description: "UNION ASSURANCE LIMITED INST",
    amount: 90_000,
    category: "uncategorized",
    beneficiary: { type: "unassigned" },
    account: "Main account",
    note: "",
    source: "imported",
    direction: "debit",
    kind: "expense",
    ...overrides,
  };
}

describe("recurring investment commitments", () => {
  it("uses the contractual total as a cap and absorbs rounding in the final month", () => {
    expect(commitmentExpectedAmount(POLICY, "2026-01")).toBe(0);
    expect(commitmentExpectedAmount(POLICY, "2026-02")).toBe(90_000);
    expect(commitmentExpectedAmount(POLICY, "2026-12")).toBe(90_000);
    expect(commitmentExpectedAmount(POLICY, "2027-01")).toBe(90_003);
    expect(commitmentExpectedAmount(POLICY, "2027-02")).toBe(0);
  });

  it("keeps a one-row correction on a bill payment, and the payment stays the bill's", () => {
    const power: FixedCost = { id: "power", label: "Power", amount: 90_000, kind: "expense", category: "housing", beneficiary: { type: "household" }, merchantMatch: ["UNION ASSURANCE"] };
    const data = emptyData();
    data.settings.members = [{ id: "alex", name: "Alex", color: "#111111", portions: [] }, { id: "robin", name: "Robin", color: "#222222", portions: [] }];
    data.fixedCosts = [power];
    data.transactions = applyCommitments([payment()], [power], []);
    const corrected = transitionTransactionClassification(data, "payment", { category: "health", beneficiary: { type: "member", memberId: "alex" } }).data;
    // Any later rule re-reads the whole ledger.
    const later = transitionCategorizeMerchant(corrected, "KEELLS", { category: "food", kind: "expense", beneficiary: { type: "household" } });
    const kept = { category: "health", beneficiary: { type: "member", memberId: "alex" }, kind: "expense" };
    expect(later.transactions[0]).toMatchObject({ ...kept, commitmentId: "power" });
    expect(commitmentMatchedTransactions(later.transactions, power, "2026-07")).toHaveLength(1);
    const billGone = transitionFixedCosts(later, []).transactions[0];
    expect(billGone).toMatchObject(kept);
    expect(billGone?.commitmentId).toBeUndefined();
  });

  it("reconciles an imported installment to the holding and excludes it from spend", () => {
    const [linked] = applyCommitments([payment()], [POLICY], [HOLDING]);
    expect(linked).toMatchObject({
      commitmentId: POLICY.id,
      holdingId: HOLDING.id,
      kind: "investment_transfer",
      category: "uncategorized",
      beneficiary: { type: "unassigned" },
    });

    const data = emptyData();
    data.assetHoldings = [HOLDING];
    data.fixedCosts = [POLICY];
    data.transactions = [linked!];
    const summary = computeMonthSummary(data, "2026-07", new Date(2026, 6, 20));
    expect(summary.cardSpend).toBe(0);
    expect(summary.fixedSpend).toBe(0);
    expect(summary.totalSpend).toBe(0);
    expect(summary.investmentContributions).toBe(90_000);
    expect(summary.plannedInvestmentContributions).toBe(0);
  });

  it("counts only the evidenced insurance portion as spend for a mixed policy", () => {
    const mixed: FixedCost = {
      ...POLICY,
      kind: "expense",
      category: "health",
      beneficiary: { type: "household" },
      investmentAmount: 80_000,
    };
    const [linked] = applyCommitments([payment()], [mixed], [HOLDING]);
    const data = emptyData();
    data.assetHoldings = [HOLDING];
    data.fixedCosts = [mixed];
    data.transactions = [linked!];
    const summary = computeMonthSummary(data, "2026-07", new Date(2026, 6, 20));
    expect(summary.cardSpend).toBe(10_000);
    expect(summary.fixedSpend).toBe(0);
    expect(summary.investmentContributions).toBe(80_000);
  });
});

describe("bills on the same account that behave differently", () => {
  const RENT: FixedCost = {
    id: "rent",
    label: "Rent",
    amount: 100_000,
    kind: "expense",
    category: "housing",
    beneficiary: { type: "household" },
    merchantMatch: ["SAMPLE LANDLORD"],
  };
  const POWER: FixedCost = { ...RENT, id: "power", label: "Electricity", amount: 20_000, varies: true };
  const paid = (id: string, date: string, amount: number, extra: Partial<Transaction> = {}) =>
    payment({ id, date, amount, description: "TRANSFER SAMPLE LANDLORD 01", ...extra });
  const ids = (rows: Transaction[], commitment: FixedCost, month: string) =>
    commitmentMatchedTransactions(rows, commitment, month).map((row) => row.id);

  it("recognises a changing bill and leaves the fixed one its own payment", () => {
    const linked = applyCommitments([
      paid("rent-oct", "2026-10-02", 100_000),
      paid("power-low", "2026-10-18", 15_300),
      paid("power-two-months", "2026-11-18", 46_000),
      paid("deposit", "2026-11-20", 250_000),
    ], [POWER, RENT], []);
    expect(linked.map((row) => row.commitmentId)).toEqual(["rent", "power", "power", undefined]);
  });

  it("still ignores a different amount on a bill that is meant to stay the same", () => {
    expect(ids([paid("other", "2026-10-18", 15_300)], RENT, "2026-10")).toEqual([]);
  });

  it("does not count a changing bill twice", () => {
    const data = emptyData();
    data.fixedCosts = [POWER];
    data.transactions = applyCommitments([paid("power", "2026-10-18", 31_000)], [POWER], []);
    const summary = computeMonthSummary(data, "2026-10", new Date(2026, 9, 20));
    expect(summary.totalSpend).toBe(31_000);
    expect(summary.paidCommitments.get("power")).toBe(31_000);
  });

  it("counts rent paid on the last day for the month it belongs to", () => {
    const rows = [
      paid("nov", "2026-11-05", 100_000),
      paid("dec", "2026-11-30", 100_000),
      paid("jan", "2026-12-30", 100_000),
    ];
    expect(ids(rows, RENT, "2026-11")).toEqual(["nov"]);
    expect(ids(rows, RENT, "2026-12")).toEqual(["dec"]);
    expect(ids(rows, RENT, "2027-01")).toEqual(["jan"]);
    expect(ids(rows, RENT, "2027-02")).toEqual([]);
  });

  it("recognises an early first payment, before the commitment starts", () => {
    const starting = { ...RENT, from: "2027-01" };
    const rows = [paid("nov", "2026-11-05", 100_000), paid("dec", "2026-11-30", 100_000), paid("jan", "2026-12-30", 100_000)];
    expect(ids(rows, starting, "2026-12")).toEqual([]);
    expect(ids(rows, starting, "2027-01")).toEqual(["jan"]);
  });

  it("leaves a bill that always falls late in its own month", () => {
    const rows = [paid("oct", "2026-10-29", 100_000), paid("nov", "2026-11-29", 100_000)];
    expect(ids(rows, RENT, "2026-10")).toEqual(["oct"]);
    expect(ids(rows, RENT, "2026-11")).toEqual(["nov"]);
    expect(ids(rows, RENT, "2026-12")).toEqual([]);
  });

  it("keeps a standing order on the 25th in its month after one odd double", () => {
    const rows = [paid("dec", "2026-01-01", 100_000), paid("jan", "2026-01-25", 100_000), paid("feb", "2026-02-25", 100_000)];
    expect(ids(rows, RENT, "2026-01")).toEqual(["dec", "jan"]);
    expect(ids(rows, RENT, "2026-02")).toEqual(["feb"]);
  });

  it("does not move a payment past the last month", () => {
    const ending = { ...RENT, until: "2026-11" };
    const rows = [paid("first", "2026-11-05", 100_000), paid("second", "2026-11-30", 100_000)];
    expect(ids(rows, ending, "2026-11")).toEqual(["first", "second"]);
    expect(ids(rows, ending, "2026-12")).toEqual([]);
  });

  it("leaves the ledger total alone and stops December asking again", () => {
    const data = emptyData();
    data.fixedCosts = [RENT];
    data.transactions = applyCommitments(
      [paid("nov", "2026-11-05", 100_000), paid("dec", "2026-11-30", 100_000)], [RENT], [],
    );
    const today = new Date(2026, 11, 10);
    expect(computeMonthSummary(data, "2026-11", today).totalSpend).toBe(200_000);
    expect(computeMonthSummary(data, "2026-12", today).totalSpend).toBe(0);
  });

  it("does not stretch a paid bill across the rest of the month", () => {
    const data = emptyData();
    data.fixedCosts = [RENT];
    data.transactions = applyCommitments([paid("rent", "2026-10-02", 100_000)], [RENT], []);
    const summary = computeMonthSummary(data, "2026-10", new Date(2026, 9, 3));
    expect(summary.projectedSpend).toBe(100_000);
  });
});
