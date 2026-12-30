import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeStateFor, type MonthlyCloseState } from "../domain/monthlyClose";
import { computeMonthSummary, reviewQueue } from "../domain/summary";
import type { Account, AppData, MonthlyClose as MonthlyCloseRecord, Transaction } from "../domain/types";
import { emptyData } from "../storage/schema";
import { BalanceView } from "./BalanceView";
import type { HomeViewProps } from "./HomeView";
import { MonthlyClose } from "./MonthlyClose";

const TODAY = new Date(2031, 3, 10);
const MONTH = "2031-03";

function household(covered = true): AppData {
  const data = emptyData();
  data.settings.currency = "LKR";
  data.settings.members = ["alex", "sam"].map((id) => ({
    id, name: id === "alex" ? "Alex" : "Sam", color: "#5b8cff",
    portions: [{ id: `${id}-pay`, label: "Pay", amount: 1_000, currency: "LKR", taxRate: 0, taxWithheld: true, window: null, schedule: { frequency: "monthly" as const }, budgetTreatment: "ordinary" as const }],
  }));
  data.accounts = ["Bank", "Card"].map((label): Account => ({
    id: label.toLowerCase(), label, owner: "alex", beneficiaryDefault: "review", match: [],
    cadence: { period: "monthly", dueDay: 31 },
    coverage: { throughDate: covered || label === "Bank" ? "2031-03-31" : "2031-02-28", confirmedAt: "2031-04-01T00:00:00.000Z", confirmedByUid: "u", source: "statement" },
  }));
  const row = (id: string, amount: number, extra: Partial<Transaction> = {}): Transaction => ({
    id, date: "2031-03-05", description: id.toUpperCase(), amount, category: "food", beneficiary: { type: "household" },
    account: "Bank", accountId: "bank", note: "", source: "imported", direction: "debit", kind: "expense", ...extra,
  });
  data.transactions = [
    row("groceries", 500),
    row("mystery", 100, { category: "uncategorized", beneficiary: { type: "unassigned" } }),
    row("crumb", 1, { category: "uncategorized" }),
  ];
  return data;
}

function stateOf(data: AppData, records: MonthlyCloseRecord[] = []): MonthlyCloseState {
  const summary = computeMonthSummary(data, MONTH, TODAY);
  return closeStateFor(MONTH, {
    accounts: data.accounts, members: data.settings.members, records, today: TODAY, firstActivityDate: "2030-01-01",
    hasActivity: () => summary.monthTransactions.length > 0, questionCount: () => summary.reviewQueueCount,
  });
}

function homeProps(data: AppData, extra: Partial<HomeViewProps> = {}): HomeViewProps {
  return {
    summary: computeMonthSummary(data, MONTH, TODAY), today: TODAY, accounts: data.accounts, members: data.settings.members,
    money: (value) => `LKR ${value}`,
    onOpenSettings: () => {}, onOpenImport: () => {}, onReviewQueue: () => {}, onConfirmIncome: () => {}, ...extra,
  };
}

let container: HTMLDivElement;
let root: Root;
beforeAll(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const button = (label: string) => {
  const match = [...container.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
  if (!match) throw new Error(`No ${label} button in: ${container.textContent}`);
  return match;
};
const click = (label: string) => act(async () => button(label).click());

describe("the next step on Balance", () => {
  async function show(state: MonthlyCloseState, data: AppData, extra: Partial<HomeViewProps> = {}) {
    await act(async () => root.render(
      <BalanceView {...homeProps(data, { monthlyClose: state, onOpenMonthlyClose: () => {}, ...extra })} onOpenBooks={() => {}} />,
    ));
    return container.querySelector<HTMLElement>("[data-close-stage]")!;
  }

  it("puts the answer first, then exactly one step, and keeps the working closed", async () => {
    const data = household(false);
    const onOpenImport = vi.fn();
    const card = await show(stateOf(data), data, { onOpenImport });
    const [answer, step] = container.querySelector(".balance-view")!.children;
    expect(answer!.className).toBe("balance-instrument");
    expect(step).toBe(card);
    expect(container.querySelectorAll("[data-close-stage]")).toHaveLength(1);
    expect(card.dataset.closeStage).toBe("upload");
    expect(card.textContent).toContain("Upload March's statement");
    expect(card.textContent).toContain("Cardafter 28 February");
    expect(card.textContent).not.toContain("Bank");
    expect(container.querySelector(".accounted-bar")).toBeNull();
    await click("Upload statements");
    expect(onOpenImport).toHaveBeenCalledTimes(1);
  });

  it("moves on to questions, then reading", async () => {
    const data = household();
    expect((await show(stateOf(data), data)).textContent).toContain("Answer 1 question");
    data.transactions = data.transactions.filter((txn) => txn.id !== "mystery");
    expect((await show(stateOf(data), data)).textContent).toContain("Read March");
  });

  it("asks for a missing exchange rate before reading the month it changes", async () => {
    const data = household();
    data.transactions = data.transactions.filter((txn) => txn.id !== "mystery");
    data.settings.members[0]!.portions[0]!.currency = "USD";
    expect((await show(stateOf(data), data)).textContent).toContain("Add USD exchange rate");
  });

  it("goes quiet when there is nothing to do", async () => {
    const data = household();
    const calm = (stage: "closed" | "wait") => show({ ...stateOf(data), stage, nextDate: "2031-05-05" }, data);
    expect((await calm("closed")).textContent).toBe("March is closed.Nothing to do until about 5 May.See the receipt");
    expect((await calm("wait")).textContent).toContain("March's last statement isn't out yet.Nothing to do until about 5 May.");
    expect(container.querySelector(".balance-action-card .button")).toBeNull();
  });

  it("hides who owes whom only when the household asks for that", async () => {
    const data = household();
    await show(stateOf(data), data);
    expect(container.querySelector(".balance-settle-card")).not.toBeNull();
    await show(stateOf(data), data, { showSettlement: false });
    expect(container.querySelector(".balance-settle-card")).toBeNull();
  });
});

describe("closing a month", () => {
  const onAnswer = vi.fn(async (..._answer: unknown[]) => undefined);
  beforeEach(() => onAnswer.mockClear());

  async function open(data: AppData, state = stateOf(data)) {
    const props = homeProps(data);
    await act(async () => root.render(
      <MonthlyClose
        state={state}
        home={props}
        catchUpProps={{
          accounts: data.accounts, members: data.settings.members, transactions: data.transactions, summary: props.summary,
          today: TODAY, onOpenImport: () => {}, onConfirmCoverage: () => {},
        }}
        sortProps={{
          queue: reviewQueue(data.transactions), transferCandidates: [], members: data.settings.members, accounts: data.accounts,
          allTransactions: data.transactions, money: props.money, undoLabel: "", onCategorizeMerchant: () => {}, onCategorizeMerchants: () => {},
          onSaveSplit: () => {}, onAdjustSplit: () => {}, onConfirmTransfer: () => {}, onRejectTransfer: () => {}, onUndo: () => {},
        }}
        plans={[]}
        onSaveEfficiencyDecision={() => { throw new Error("not used"); }}
        onAnswer={onAnswer}
        onBack={() => {}}
      />,
    ));
  }

  it("asks only what matters, then reads and closes on one page", async () => {
    const data = household();
    await open(data);
    expect(container.textContent).toContain("MYSTERY");
    expect(container.textContent).toContain("1 left to sort");
    // Answering it finishes the questions; the immaterial tail is never promoted.
    data.transactions = data.transactions.map((txn) => txn.id === "mystery"
      ? { ...txn, category: "food", beneficiary: { type: "household" } } : txn);
    await open(data);
    expect(container.textContent).toContain("That was the last question.");
    expect(container.textContent).not.toContain("CRUMB");
    await click("Continue");
    expect(onAnswer).toHaveBeenLastCalledWith(["sort"], 1, undefined);

    expect(container.querySelector("h1")?.textContent).toBe("You saved LKR 1399.");
    expect(container.textContent).not.toContain("Provisional");
    // February was never read, so nothing is "up" from it.
    expect(container.textContent).toContain("Groceries: LKR 600.");
    await click("Close March");
    expect(onAnswer).toHaveBeenLastCalledWith(["catch-up", "sort", "read", "decide"], 1, undefined);
    expect(container.querySelector("h1")?.textContent).toBe("March is closed.");
  });

  it("closes without claiming what was saved while the answers left out could change it", async () => {
    const data = household();
    data.settings.targetSaveRate = 25;
    data.transactions = data.transactions.map((txn) => ({ ...txn, amount: txn.id === "groceries" ? 1_400 : txn.id === "mystery" ? 500 : txn.amount }));
    await open(data);
    await click("Leave the rest");
    expect(container.querySelector("h1")?.textContent).toBe("What March saved isn't known yet.");
    expect(container.textContent).toContain("LKR 501 isn't sorted yet.");
    await click("Close March");
    expect(container.textContent).toContain("SavedNot known yet");
    expect(container.textContent).not.toContain("LKR 99");
  });

  it("closes without a missing statement, and keeps saying so", async () => {
    const data = household(false);
    data.transactions = data.transactions.filter((txn) => txn.id !== "mystery");
    await open(data);
    expect(container.textContent).toContain("March stays marked provisional");
    await click("Continue without them");
    expect(onAnswer).toHaveBeenLastCalledWith(["catch-up"], 0, undefined);
    expect(container.textContent).toContain("Provisional: overdue Card");
    await click("Close March");
    expect(container.textContent).toContain("Still provisional: overdue Card");
  });

  it("stays on the page when an answer could not be saved", async () => {
    const data = household();
    onAnswer.mockRejectedValueOnce(new Error("offline"));
    await open(data);
    await click("Leave the rest");
    expect(container.textContent).toContain("MYSTERY");
    await click("Leave the rest");
    expect(container.textContent).toContain("Close March");
  });
});
