import { describe, expect, it } from "vitest";
import {
  closeQuestions,
  monthlyCloseIsClosed,
  monthlyCloseState,
  normalizeMonthlyClose,
} from "./monthlyClose";
import type { ReviewItem } from "./summary";
import { MONTHLY_CLOSE_STEP_IDS, type Account, type MonthlyClose } from "./types";

function account(id: string, closingDay: number, throughDate = ""): Account {
  return {
    id, label: id, owner: "alex", beneficiaryDefault: "review", match: [],
    cadence: { period: "monthly", dueDay: closingDay },
    ...(throughDate ? { coverage: { throughDate, confirmedAt: `${throughDate}T12:00:00.000Z`, confirmedByUid: "u", source: "statement" as const } } : {}),
  };
}

function record(month: string, overrides: Partial<MonthlyClose> = {}): MonthlyClose {
  return {
    id: `close_${month}`, householdId: "household", uid: "u", month,
    closedAt: "2031-04-06T00:00:00.000Z", stepsCompleted: [...MONTHLY_CLOSE_STEP_IDS], sortedCount: 0, ...overrides,
  };
}

function state(today: [number, number, number], options: {
  accounts?: Account[];
  records?: MonthlyClose[];
  selected?: string;
  first?: string;
  questions?: number;
  active?: boolean;
} = {}) {
  const result = monthlyCloseState({
    accounts: options.accounts ?? [],
    members: [],
    records: options.records ?? [],
    selectedMonth: options.selected ?? "2031-04",
    today: new Date(today[0], today[1] - 1, today[2]),
    firstActivityDate: options.first ?? "2030-01-02",
    hasActivity: () => options.active ?? true,
    questionCount: () => options.questions ?? 0,
  });
  return { month: result.month, stage: result.stage, nextDate: result.nextDate };
}

describe("the one next step", () => {
  const bank = (through: string) => account("bank", 31, through);

  it("walks upload, questions, read, closed for the last finished month", () => {
    expect(state([2031, 4, 10], { accounts: [bank("2031-02-28")] })).toMatchObject({ month: "2031-03", stage: "upload" });
    const accounts = [bank("2031-03-31")];
    expect(state([2031, 4, 10], { accounts, questions: 3 })).toMatchObject({ month: "2031-03", stage: "questions" });
    expect(state([2031, 4, 10], { accounts })).toMatchObject({ month: "2031-03", stage: "read" });
    expect(state([2031, 4, 10], { accounts, records: [record("2031-03")], questions: 3 }))
      .toEqual({ month: "2031-03", stage: "closed", nextDate: "2031-05-05" });
  });

  it("stays quiet until the last statement is due, so there is one sitting", () => {
    const accounts = [bank("2031-02-28"), account("card", 20, "2031-03-20")];
    const records = [record("2031-02")];
    expect(state([2031, 4, 2], { accounts, records })).toEqual({ month: "2031-03", stage: "wait", nextDate: "2031-04-25" });
    // The bank statement is ready by now; the card's is not, so nothing is asked yet.
    expect(state([2031, 4, 12], { accounts, records }).stage).toBe("wait");
    expect(state([2031, 4, 26], { accounts, records }).stage).toBe("upload");
  });

  it("returns to the month before when a late-closing card only then covers it", () => {
    const accounts = [bank("2031-02-28"), account("card", 28, "2031-02-28")];
    // On 4 May, April still waits for the 28 May statement, but March is fully available.
    expect(state([2031, 5, 4], { accounts })).toMatchObject({ month: "2031-03", stage: "upload" });
    expect(state([2031, 5, 4], { accounts, records: [record("2031-03")] }))
      .toEqual({ month: "2031-04", stage: "wait", nextDate: "2031-06-02" });
    // A skipped month is not brought up again once the latest one is closed.
    expect(state([2031, 5, 4], { accounts, records: [record("2031-04")] })).toMatchObject({ month: "2031-04", stage: "closed" });
  });

  it("does not chase a month the ledger never held", () => {
    const accounts = [bank("2031-02-28"), account("card", 28)];
    expect(state([2031, 5, 4], { accounts, first: "2031-03-24" })).toMatchObject({ month: "2031-04", stage: "wait" });
  });

  it("asks a brand-new household for statements instead of telling it to wait", () => {
    expect(state([2031, 4, 2], { accounts: [account("card", 28)], first: "", active: false })).toMatchObject({ month: "2031-03", stage: "upload" });
    expect(state([2031, 4, 2], { first: "", active: false }).stage).toBe("upload");
    // Activity without registered accounts can still be read, as provisional.
    expect(state([2031, 4, 2]).stage).toBe("read");
  });

  it("accepts a provisional answer without calling the month complete", () => {
    const accounts = [bank("2031-02-28")];
    const partial = record("2031-03", { closedAt: "", stepsCompleted: ["catch-up"] });
    expect(state([2031, 4, 10], { accounts, records: [partial], questions: 2 }).stage).toBe("questions");
    expect(state([2031, 4, 10], { accounts, records: [{ ...partial, stepsCompleted: ["catch-up", "sort"] }], questions: 2 }).stage).toBe("read");
    const full = monthlyCloseState({
      accounts, members: [], records: [record("2031-03")], selectedMonth: "2031-03", today: new Date(2031, 3, 10),
      firstActivityDate: "2030-01-02", hasActivity: () => true, questionCount: () => 0,
    });
    expect(full).toMatchObject({ stage: "closed", completeness: { complete: false } });
  });

  it("lets a finished older month be closed or reread only when it was opened on purpose", () => {
    const accounts = [bank("2031-03-31")];
    const records = [record("2031-03")];
    expect(state([2031, 4, 10], { accounts, records, selected: "2031-01" })).toMatchObject({ month: "2031-01", stage: "read" });
    expect(state([2031, 4, 10], { accounts, records: [...records, record("2031-01")], selected: "2031-01" }))
      .toEqual({ month: "2031-01", stage: "closed", nextDate: "2031-05-05" });
    expect(state([2031, 4, 10], { accounts: [], records, selected: "2031-01" })).toMatchObject({ month: "2031-03", stage: "closed" });
    // An unfinished latest month still comes first.
    expect(state([2031, 4, 10], { accounts, selected: "2031-01" })).toMatchObject({ month: "2031-03", stage: "read" });
  });

  it("works across a year boundary", () => {
    expect(state([2031, 1, 8], { accounts: [bank("2030-11-30")], selected: "2031-01" })).toMatchObject({ month: "2030-12", stage: "upload" });
  });
});

describe("monthly close records", () => {
  it("is closed only with all four answers and a closing time", () => {
    expect(monthlyCloseIsClosed(record("2031-03"))).toBe(true);
    expect(monthlyCloseIsClosed(record("2031-03", { closedAt: "" }))).toBe(false);
    expect(monthlyCloseIsClosed(record("2031-03", { stepsCompleted: ["catch-up", "sort", "read"] }))).toBe(false);
    expect(monthlyCloseIsClosed(null)).toBe(false);
  });

  it("normalizes malformed cloud records without allowing render-time failures", () => {
    expect(normalizeMonthlyClose({
      householdId: "household", uid: "user", month: "2031-03",
      stepsCompleted: ["catch-up", "unknown", null], sortedCount: -4.8, closedAt: 123,
    }, "doc-1")).toEqual({
      id: "doc-1", householdId: "household", uid: "user", month: "2031-03",
      closedAt: "", stepsCompleted: ["catch-up"], sortedCount: 0,
    });
    expect(normalizeMonthlyClose({ householdId: "household", uid: "user", month: "2031-13" }, "doc-2")).toBeNull();
    expect(normalizeMonthlyClose({ stepsCompleted: "sort" }, "doc-3")).toBeNull();
  });
});

describe("closeQuestions", () => {
  it("asks what changes the month and leaves the small tail alone", () => {
    const item = (merchant: string, total: number, hasUnassignedBeneficiary = false): ReviewItem =>
      ({ merchant, total, count: 1, hasUnassignedBeneficiary, accountContexts: [] });
    const queue = [item("BIG", 500), item("MID", 200), item("CRUMB", 2), item("WHOSE", 1, true)];
    expect(closeQuestions(queue, 1_000).map((entry) => entry.merchant)).toEqual(["WHOSE", "BIG", "MID"]);
  });
});
