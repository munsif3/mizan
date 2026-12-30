import { describe, expect, it } from "vitest";
import { emptyData } from "../storage/schema";
import { detectIncomeCandidates } from "./incomeMatch";
import { readPromise, type MissingPay } from "./promise";
import { apartTotals, computeHistory, computeMonthSummary } from "./summary";
import type { AppData, Member, Transaction } from "./types";

const TODAY = new Date(2031, 3, 20);
const pay = (memberId: string, amount: number, currency = "LKR") => ({
  id: `${memberId}-pay`, label: "Pay", amount, currency, taxRate: 0, taxWithheld: true, window: null,
  schedule: { frequency: "monthly" as const }, budgetTreatment: "ordinary" as const,
});
const person = (id: string, name: string, portions: Member["portions"] = []): Member => ({ id, name, color: "#5b8cff", portions });
const row = (id: string, amount: number, extra: Partial<Transaction> = {}): Transaction => ({
  id, date: "2031-03-05", description: id.toUpperCase(), amount, category: "food", beneficiary: { type: "household" },
  account: "Alex bank", accountId: "alex-bank", note: "", source: "imported", direction: "debit", kind: "expense", ...extra,
});
const credit = (id: string, amount: number, accountId: string, extra: Partial<Transaction> = {}) =>
  row(id, amount, { accountId, direction: "credit", kind: "account_credit", category: "uncategorized", ...extra });

/** Alex earns 100,000 and promises 25%. Robin's pay is not set up. */
function household(transactions: Transaction[]): AppData {
  const data = emptyData();
  data.settings.currency = "LKR";
  data.settings.targetSaveRate = 25;
  data.settings.members = [person("alex", "Alex", [pay("alex", 100_000)]), person("robin", "Robin")];
  data.settings.customCategories = [{ id: "roof", label: "Roof work", color: "#111111", apart: true }, { id: "pets", label: "Pets", color: "#222222" }];
  data.accounts = [
    { id: "alex-bank", label: "Alex bank", owner: "alex", beneficiaryDefault: "review", match: [] },
    { id: "robin-bank", label: "Robin bank", owner: "robin", beneficiaryDefault: "review", match: [] },
    { id: "robin-usd", label: "Robin dollars", owner: "robin", beneficiaryDefault: "review", match: [], currency: "USD" },
  ];
  data.transactions = transactions;
  return data;
}
const march = (data: AppData) => computeMonthSummary(data, "2031-03", TODAY);
const verdict = (...transactions: Transaction[]) => march(household(transactions)).promise.verdict;

describe("readPromise", () => {
  const read = (saved: number, unsorted = 0, missingPay: MissingPay[] = [], targetSaveRate = 25) =>
    readPromise({ income: 100_000, saved, targetSaveRate, missingPay, unsorted }).verdict;
  const robin = (arrived: number | null): MissingPay => ({ memberId: "robin", name: "Robin", currency: "", arrived });

  it("judges a month when nothing is missing", () => {
    expect([read(30_000), read(25_000), read(24_999), read(0, 0, [], 0)]).toEqual(["ahead", "level", "short", "none"]);
  });

  it("is unknown only while the missing answers could close the distance", () => {
    expect(read(15_000, 9_999)).toBe("short");
    expect(read(15_000, 10_000)).toBe("unknown");
    // A quarter of pay that turns up is promised too, so 10,000 more takes 13,334.
    expect(read(15_000, 0, [robin(13_333)])).toBe("short");
    expect(read(15_000, 0, [robin(13_334)])).toBe("unknown");
    expect(read(15_000, 0, [robin(null)])).toBe("unknown");
  });

  it("stays ahead whatever is missing, since missing answers can only help", () => {
    expect(read(30_000, 50_000, [robin(null)])).toBe("ahead");
  });
});

describe("a month with answers missing", () => {
  it("is short when every payment is sorted", () => {
    expect(verdict(row("food", 90_000))).toBe("short");
    expect(verdict(row("food", 60_000))).toBe("ahead");
  });

  it("is unknown when enough of it is unsorted", () => {
    expect(verdict(row("food", 70_000), row("mystery", 20_000, { category: "uncategorized" }))).toBe("unknown");
    expect(verdict(row("food", 90_000), row("mystery", 1_000, { category: "uncategorized" }))).toBe("short");
  });

  it("names the partner whose money arrived but whose pay is not set up", () => {
    const summary = march(household([row("food", 90_000), credit("salary", 200_000, "robin-bank")]));
    expect(summary.promise).toMatchObject({ verdict: "unknown", missingPay: [{ name: "Robin", currency: "", arrived: 200_000 }] });
    expect(march(household([row("food", 90_000), credit("salary", 200, "robin-usd")])).promise.missingPay[0]?.arrived).toBeNull();
  });

  it("never treats a partner without pay as missing when nothing arrived", () => {
    expect(march(household([row("food", 90_000)])).promise).toMatchObject({ verdict: "short", missingPay: [] });
    const transfer = credit("transfer", 50_000, "robin-bank", { kind: "internal_transfer" });
    expect(march(household([row("food", 90_000), transfer])).promise.missingPay).toEqual([]);
  });

  it("does not call pay missing when the person's pay is set up and their salary arrives", () => {
    expect(march(household([row("food", 90_000), credit("salary", 100_000, "alex-bank")])).promise).toMatchObject({ verdict: "short", missingPay: [] });
  });

  it("is unknown while pay has no exchange rate, and known once it does", () => {
    const data = household([row("food", 110_000)]);
    data.settings.members[1]!.portions = [pay("robin", 100, "USD")];
    expect(march(data).promise).toMatchObject({ verdict: "unknown", missingPay: [{ name: "Robin", currency: "USD", arrived: null }] });
    data.settings.fxRates = { USD: 300 };
    expect(march(data).promise).toMatchObject({ verdict: "short", missingPay: [] });
  });

  it("weighs unsorted payments at the pace the forecast carries them", () => {
    // By 10 April: 30,000 unsorted of 40,000 becomes 90,000 of 120,000 by month end.
    const early = new Date(2031, 3, 10);
    const april = (extra: Partial<Transaction>) => computeMonthSummary(household([
      row("food", 10_000, { date: "2031-04-02" }), row("mystery", 30_000, { date: "2031-04-03", ...extra }),
    ]), "2031-04", early).promise;
    expect(april({ category: "uncategorized" })).toMatchObject({ verdict: "unknown", unsorted: 90_000, difference: -45_000 });
    expect(april({}).verdict).toBe("short");
  });

  it("gives Trend the same answer", () => {
    const known = (...transactions: Transaction[]) => computeHistory(household(transactions), ["2031-03"], TODAY)[0]!.known;
    expect(known(row("food", 90_000))).toBe(true);
    expect(known(row("food", 70_000), row("mystery", 20_000, { category: "uncategorized" }))).toBe(false);
    expect(known(row("food", 90_000), credit("salary", 200_000, "robin-bank"))).toBe(false);
  });
});

describe("an undertaking kept apart", () => {
  const ROOF = { category: "custom:roof" as const };
  const rows = [
    row("food", 60_000), row("pets", 5_000, { category: "custom:pets" }), row("tiles", 400_000, ROOF),
    row("labour", 100_000, { ...ROOF, date: "2031-02-10" }), credit("gift", 350_000, "alex-bank", ROOF),
  ];

  it("is left out of the promise and of Trend, but stays in what was recorded", () => {
    const summary = march(household(rows));
    expect(summary).toMatchObject({ cardSpend: 65_000, totalSpend: 65_000, projectedSaved: 35_000, sharedSpend: 465_000 });
    expect(summary.promise.verdict).toBe("ahead");
    expect(summary.categoryRows.map((item) => item.key)).toEqual(["food", "custom:pets"]);
    expect(summary.attribution.recordedSpend).toBe(465_000);
    expect(computeHistory(household(rows), ["2031-03"], TODAY)[0]).toMatchObject({ spend: 65_000, known: true });
  });

  it("shows the month and the total so far, with what the household paid itself", () => {
    const [roof] = march(household(rows)).apart;
    expect(roof).toMatchObject({ name: "Roof work", paid: 400_000, given: 350_000, value: 50_000 });
    expect(roof?.soFar).toMatchObject({ paid: 500_000, given: 350_000, value: 150_000 });
    expect(apartTotals(household([row("food", 1)]), [row("food", 1)])).toEqual([]);
  });

  it("changes nothing for a category that is not kept apart", () => {
    const data = household(rows);
    data.settings.customCategories = data.settings.customCategories.map(({ apart: _apart, ...item }) => item);
    expect(march(data)).toMatchObject({ cardSpend: 465_000, apart: [] });
  });

  it("does not take money given for it as anybody's pay", () => {
    const given = credit("gift", 100_000, "alex-bank", ROOF);
    const suggest = (txn: Transaction) => {
      const data = household([txn]);
      return detectIncomeCandidates(data.settings.members, data.transactions, data.accounts, [], "LKR", {}, "2031-03").length;
    };
    expect([suggest({ ...given, category: "uncategorized" }), suggest(given)]).toEqual([1, 0]);
    const robins = credit("gift", 350_000, "robin-bank", ROOF);
    expect(march(household([row("food", 90_000), robins])).promise.missingPay).toEqual([]);
  });
});
