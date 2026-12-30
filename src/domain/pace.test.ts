import { describe, expect, it } from "vitest";
import { emptyData } from "../storage/schema";
import { computeMonthSummary } from "./summary";
import type { Account, AppData, Transaction } from "./types";

const TODAY = new Date(2026, 11, 28);

function card(id: string, throughDate = "", rest: Partial<Account> = {}): Account {
  return {
    id, label: id, owner: "alex", beneficiaryDefault: "review", match: [],
    ...(throughDate ? { coverage: { throughDate, confirmedAt: "2026-12-11T00:00:00Z", confirmedByUid: "u1", source: "statement" as const } } : {}),
    ...rest,
  };
}

function spent(date: string, amount: number, accountId = "visa", rest: Partial<Transaction> = {}): Transaction {
  return {
    id: `${accountId}-${date}-${amount}`, date, amount, description: "GROCER", category: "food", beneficiary: { type: "household" },
    account: accountId, accountId, note: "", source: "imported", direction: "debit", kind: "expense", ...rest,
  };
}

function household(accounts: Account[], transactions: Transaction[]): AppData {
  const data = emptyData();
  data.settings.currency = "LKR";
  data.settings.targetSaveRate = 20;
  data.settings.members = [{ id: "alex", name: "Alex", color: "#111111", portions: [{
    id: "pay", label: "Salary", amount: 500_000, currency: "LKR", taxRate: 0, taxWithheld: true, window: null,
    schedule: { frequency: "monthly" }, budgetTreatment: "ordinary",
  }] }];
  return { ...data, accounts, transactions };
}

const read = (accounts: Account[], transactions: Transaction[]) => computeMonthSummary(household(accounts, transactions), "2026-12", TODAY);

describe("the pace of a running month", () => {
  it("goes by the days a statement covers, not by the calendar", () => {
    // 100,000 in the ten days that were read is 310,000 a month, whatever today is.
    const summary = read([card("visa", "2026-12-10")], [spent("2026-12-03", 60_000), spent("2026-12-10", 40_000)]);
    expect(summary.projectedSpend).toBeCloseTo(310_000, 6);
    expect(summary.promise.difference).toBe(90_000);
  });

  it("lets every account carry on from its own last day", () => {
    const summary = read(
      [card("visa", "2026-12-10"), card("bank", "2026-12-28")],
      [spent("2026-12-03", 100_000), spent("2026-12-20", 28_000, "bank")],
    );
    expect(summary.projectedSpend).toBeCloseTo(310_000 + 31_000, 6);
  });

  it("does not stretch one day's shopping over a whole month", () => {
    expect(read([card("visa", "2026-12-01")], [spent("2026-12-01", 7_000)]).projectedSpend).toBeCloseTo(31_000, 6);
  });

  it("counts by the calendar when nobody has said how far an account was read", () => {
    expect(read([card("visa")], [spent("2026-12-03", 28_000)]).projectedSpend).toBeCloseTo(31_000, 6);
    expect(read([card("cash", "2026-12-03", { cadence: { period: "manual" } })], [spent("2026-12-03", 28_000, "cash")]).projectedSpend).toBeCloseTo(31_000, 6);
  });

  it("carries unsorted payments forward as fast as all the others", () => {
    // The last ten days are known from the sorted row, so the unsorted 50,000 is part of the same twenty.
    const summary = read([card("visa", "2026-12-10")], [
      spent("2026-12-05", 50_000, "visa", { category: "uncategorized", beneficiary: { type: "unassigned" } }), spent("2026-12-20", 50_000),
    ]);
    expect(summary.projectedSpend).toBeCloseTo(155_000, 6);
    expect(summary.promise.unsorted).toBeCloseTo(77_500, 6);
  });

  it("adds a bill once, however few days were read", () => {
    const data = household([card("visa", "2026-12-10")], [spent("2026-12-03", 100_000), spent("2026-12-05", 80_000, "visa", { description: "RENT", commitmentId: "rent" })]);
    data.fixedCosts = [{ id: "rent", label: "Rent", amount: 80_000, kind: "expense", category: "housing", beneficiary: { type: "household" } }];
    expect(computeMonthSummary(data, "2026-12", TODAY).projectedSpend).toBeCloseTo(390_000, 6);
  });
});

describe("accounts nobody has read this month", () => {
  const earlier = (amount: number) => ["09", "10", "11"].map((month) => spent(`2026-${month}-05`, amount, "amex"));
  const visa = [card("visa", "2026-12-28"), card("amex", "2026-11-30")];

  it("does not call a month ahead while an unread card could turn it", () => {
    const summary = read(visa, [spent("2026-12-03", 56_000), ...earlier(400_000)]);
    expect(summary.promise.difference).toBeGreaterThan(0);
    expect(summary.promise).toMatchObject({ verdict: "unknown", unread: ["amex"] });
    // A label never changes what was recorded.
    expect(summary.totalSpend).toBe(56_000);
  });

  it("still says ahead when the usual spending there would not change it", () => {
    expect(read(visa, [spent("2026-12-03", 56_000), ...earlier(20_000)]).promise).toMatchObject({ verdict: "ahead", unread: ["amex"] });
  });

  it("still says short, because an unread card can only make it worse", () => {
    expect(read(visa, [spent("2026-12-03", 560_000), ...earlier(20_000)]).promise.verdict).toBe("short");
  });

  it("leaves out accounts that are read, unused, closed, or only bought something once", () => {
    const now = spent("2026-12-03", 56_000);
    expect(read([card("visa", "2026-12-28"), card("amex", "2026-12-09")], [now, ...earlier(400_000)]).promise.unread).toEqual([]);
    expect(read(visa, [now]).promise.unread).toEqual([]);
    expect(read([visa[0]!, card("amex", "2026-11-30", { inactiveFrom: "2026-12-01" })], [now, ...earlier(400_000)]).promise.unread).toEqual([]);
    expect(read(visa, [now, spent("2026-10-05", 400_000, "amex")]).promise.unread).toEqual([]);
  });

  it("does not call an account unread when a bill from it is already here", () => {
    const rent = spent("2026-12-02", 1_000, "amex", { description: "RENT", commitmentId: "rent" });
    const data = household(visa, [spent("2026-12-03", 56_000), rent, ...earlier(400_000)]);
    data.fixedCosts = [{ id: "rent", label: "Rent", amount: 1_000, kind: "expense", category: "housing", beneficiary: { type: "household" } }];
    expect(computeMonthSummary(data, "2026-12", TODAY).promise.unread).toEqual([]);
  });

  it("does not bring it up for a month that is over", () => {
    expect(computeMonthSummary(household(visa, earlier(20_000)), "2026-11", TODAY).promise.unread).toEqual([]);
  });
});
