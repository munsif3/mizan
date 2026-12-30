import { describe, expect, it } from "vitest";
import { confirmAccountCoverage, monthCompleteness } from "./accountCoverage";
import { convertAtRate } from "./fx";
import {
  applyConfirmedPeriods,
  holdUnconvertedRows,
  resolveStatementEvidence,
  undoConfirmedPeriods,
} from "./statementEvidence";
import type { Account, Transaction } from "./types";

const TODAY = "2031-04-10";
const audit = { confirmedAt: "2031-04-10T08:00:00.000Z", confirmedByUid: "user" };

function account(id: string, through = "", extra: Partial<Account> = {}): Account {
  return {
    id,
    label: `${id} label`,
    owner: "alex",
    beneficiaryDefault: "review",
    match: [`BANK ${id}`],
    ...(through
      ? { coverage: { throughDate: through, confirmedAt: "2031-01-01T00:00:00.000Z", confirmedByUid: "user", source: "statement" as const } }
      : {}),
    ...extra,
  };
}

function section(id: string, start: string, end: string, extra = {}) {
  return { account: `BANK ${id}`, start, end, ...extra };
}

function row(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: "row", date: "2031-03-05", description: "SAMPLE", amount: 100, category: "uncategorized",
    beneficiary: { type: "unassigned" }, account: "BANK usd", note: "", source: "imported",
    direction: "debit", kind: "expense", ...overrides,
  };
}

describe("resolveStatementEvidence", () => {
  it("confirms each account to its own stated end, even when no row reaches it", () => {
    const resolved = resolveStatementEvidence(
      [section("a", "2031-02-24", "2031-03-23"), section("b", "2031-03-01", "2031-03-31")],
      [account("a", "2031-02-23"), account("b")],
      TODAY,
    );
    expect(resolved.confirmed.map(({ accountId, start, end }) => [accountId, start, end])).toEqual([
      ["a", "2031-02-24", "2031-03-23"],
      ["b", "2031-03-01", "2031-03-31"],
    ]);
    expect(resolved.review).toEqual([]);
  });

  it("joins back-to-back statements but stops for a missing one", () => {
    const accounts = [account("a", "2031-01-23")];
    const february = section("a", "2031-01-24", "2031-02-23");
    const march = section("a", "2031-02-24", "2031-03-23");
    expect(resolveStatementEvidence([march, february], accounts, TODAY).confirmed)
      .toMatchObject([{ start: "2031-01-24", end: "2031-03-23" }]);
    const gap = resolveStatementEvidence([march], accounts, TODAY);
    expect(gap.confirmed).toEqual([]);
    expect(gap.review).toMatchObject([{ reason: "gap", end: "2031-03-23", confirmedThrough: "2031-01-23" }]);
  });

  it("never moves coverage backwards and ignores future or malformed periods", () => {
    const accounts = [account("a", "2031-03-31")];
    expect(resolveStatementEvidence([section("a", "2031-01-24", "2031-02-23")], accounts, TODAY))
      .toEqual({ confirmed: [], review: [], alreadyCovered: ["a"] });
    for (const bad of [
      section("a", "2031-04-01", "2031-04-30"),
      section("a", "2031-04-09", "2031-04-01"),
      section("a", "2031-04-01", "2031-04-31"),
      { account: "BANK a" },
    ]) {
      expect(resolveStatementEvidence([bad], accounts, TODAY)).toEqual({ confirmed: [], review: [], alreadyCovered: [] });
    }
  });

  it("asks when the account is uncertain, belongs elsewhere, or uses another currency", () => {
    const period = ["2031-03-01", "2031-03-31"] as const;
    const twins = [account("a", "", { match: ["BANK"] }), account("b", "", { match: ["BANK"] })];
    expect(resolveStatementEvidence([section("x", ...period)], twins, TODAY).review).toMatchObject([{ reason: "account" }]);
    expect(resolveStatementEvidence(
      [section("a", ...period, { scopedAccountId: "b" })], [account("a"), account("b")], TODAY,
    )).toMatchObject({ confirmed: [], review: [{ accountId: "b", reason: "account" }] });
    expect(resolveStatementEvidence(
      [section("a", ...period, { currency: "USD" })], [account("a", "", { currency: "LKR" })], TODAY,
    ).review).toMatchObject([{ reason: "currency" }]);
    // An unregistered label is simply not evidence for anything registered.
    expect(resolveStatementEvidence([section("z", ...period)], [account("a")], TODAY).confirmed).toEqual([]);
    // Choosing the account by hand is enough when nothing else claims the text.
    expect(resolveStatementEvidence(
      [section("z", ...period, { scopedAccountId: "a" })], [account("a")], TODAY,
    ).confirmed).toMatchObject([{ accountId: "a", end: "2031-03-31" }]);
  });
});

describe("coverage undo", () => {
  it("completes a month and takes back only what it changed", () => {
    const before = [account("a", "2031-02-28", { statementDay: 28, statementDaySource: "inferred" }), account("b", "2031-03-31")];
    const complete = (accounts: Account[]) => monthCompleteness(accounts, [], "2031-03", new Date(2031, 3, 10)).complete;
    expect(complete(before)).toBe(false);
    const applied = applyConfirmedPeriods(before, [{ accountId: "a", label: "a label", start: "2031-03-01", end: "2031-03-31" }], audit);
    expect(complete(applied.accounts)).toBe(true);
    expect(applied.accounts[1]).toBe(before[1]);

    const renamed = applied.accounts.map((item) => item.id === "a" ? { ...item, label: "Renamed" } : item);
    const undone = undoConfirmedPeriods(renamed, applied.undo);
    expect(undone).toMatchObject({ restored: ["a label"], superseded: [] });
    expect(undone.accounts[0]).toEqual({ ...before[0], label: "Renamed" });
    expect(complete(undone.accounts)).toBe(false);
  });

  it("restores an account that had no coverage at all", () => {
    const before = [account("a")];
    const applied = applyConfirmedPeriods(before, [{ accountId: "a", label: "a", start: "2031-03-01", end: "2031-03-31" }], audit);
    expect(undoConfirmedPeriods(applied.accounts, applied.undo).accounts).toEqual(before);
  });

  it("keeps a later answer and a closing day typed by hand", () => {
    const applied = applyConfirmedPeriods([account("a")], [{ accountId: "a", label: "a", start: "2031-03-01", end: "2031-03-31" }], audit);
    const later = applied.accounts.map((item) => confirmAccountCoverage(item, "2031-04-08", {
      confirmedAt: "2031-04-10T09:00:00.000Z", confirmedByUid: "other", source: "manual",
    }));
    expect(undoConfirmedPeriods(later, applied.undo)).toEqual({ accounts: later, restored: [], superseded: ["a label"] });
    const manualDay = applied.accounts.map((item) => ({ ...item, statementDay: 12, statementDaySource: "manual" as const }));
    expect(undoConfirmedPeriods(manualDay, applied.undo).accounts[0]).toEqual({ ...account("a"), statementDay: 12, statementDaySource: "manual" });
  });
});

describe("holdUnconvertedRows", () => {
  const evidence = [section("usd", "2031-03-01", "2031-03-31", { currency: "USD" })];

  it("holds foreign rows without a stated value and lets the rest through", () => {
    const converted = row({ id: "fx", note: "FX conversion: USD 5 at 300 = LKR 1,500" });
    const local = row({ id: "local", account: "BANK a" });
    const result = holdUnconvertedRows([row(), converted, local], evidence, [], "LKR");
    expect(result.ready.map((txn) => txn.id)).toEqual(["fx", "local"]);
    expect(result.held).toMatchObject([{ account: "BANK usd", currency: "USD", transactions: [{ id: "row", amount: 100 }] }]);
    expect(holdUnconvertedRows([row()], evidence, [], "USD").held).toEqual([]);
  });

  it("recognizes rows already added, whatever rate was used", () => {
    const saved = convertAtRate(row(), "USD", 301.5, "LKR");
    expect(saved).toMatchObject({ amount: 30_150, note: "FX conversion: USD 100 at 301.5 = LKR 30,150" });
    expect(holdUnconvertedRows([row()], evidence, [saved], "LKR")).toMatchObject({ held: [], duplicates: 1 });
    // A second genuine purchase of the same amount is still a new question.
    expect(holdUnconvertedRows([row(), row({ id: "again" })], evidence, [saved], "LKR").held[0]?.transactions).toHaveLength(1);
  });

  it("goes by the account's own currency when the file prints none", () => {
    const dollars = account("dollars", "", { currency: "USD" });
    const rupees = account("rupees", "", { currency: "LKR" });
    const typedFile = [row({ id: "usd", account: dollars.label, accountId: "dollars" }), row({ id: "lkr", account: rupees.label, accountId: "rupees" })];
    const result = holdUnconvertedRows(typedFile, [], [], "LKR", [dollars, rupees]);
    expect(result.ready.map((txn) => txn.id)).toEqual(["lkr"]);
    expect(result.held).toMatchObject([{ account: dollars.label, currency: "USD", transactions: [{ id: "usd" }] }]);
    // What the statement prints is surer than what someone chose in Settings.
    const printed = [{ account: "BANK dollars", currency: "LKR" }];
    expect(holdUnconvertedRows([row({ account: "BANK dollars" })], printed, [], "LKR", [dollars]).held).toEqual([]);
    expect(holdUnconvertedRows(typedFile, [], [], "", [dollars, rupees]).held).toEqual([]);
  });
});
