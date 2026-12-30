import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { reviewQueue } from "../domain/summary";
import type { Transaction } from "../domain/types";
import { SortView } from "./SortView";

const members = [
  { id: "munsif", name: "Munsif", color: "#14483a", portions: [] },
  { id: "sara", name: "Sara", color: "#7a4d8f", portions: [] },
];

function row(id: string, description: string, overrides: Partial<Transaction> = {}): Transaction {
  return {
    id,
    date: "2026-07-26",
    description,
    amount: 34_600,
    category: "uncategorized",
    beneficiary: { type: "unassigned" },
    account: "Sara's HSBC",
    note: "",
    source: "imported",
    direction: "debit",
    kind: "expense",
    classificationLocked: true,
    ...overrides,
  };
}

describe("SortView", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeAll(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(async () => {
    if (root) await act(async () => root?.unmount());
    container?.remove();
    root = null;
    container = null;
  });

  async function mount(transactions: Transaction[], overrides: Partial<React.ComponentProps<typeof SortView>> = {}) {
    const onCategorizeMerchant = overrides.onCategorizeMerchant ?? vi.fn();
    const onCategorizeMerchants = overrides.onCategorizeMerchants ?? vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root?.render(
      <SortView
        queue={reviewQueue(transactions)}
        transferCandidates={[]}
        members={members}
        accounts={[]}
        allTransactions={transactions}
        money={(value) => `LKR ${value.toFixed(2)}`}
        undoLabel=""
        onCategorizeMerchant={onCategorizeMerchant}
        onCategorizeMerchants={onCategorizeMerchants}
        onSaveSplit={overrides.onSaveSplit ?? vi.fn()}
        onAdjustSplit={overrides.onAdjustSplit ?? vi.fn()}
        onConfirmTransfer={overrides.onConfirmTransfer ?? vi.fn()}
        onRejectTransfer={overrides.onRejectTransfer ?? vi.fn()}
        onUndo={overrides.onUndo ?? vi.fn()}
        {...overrides}
      />,
    ));
    return { onCategorizeMerchant, onCategorizeMerchants };
  }

  it("keeps a loan payment a loan payment when it is sorted", async () => {
    const onCategorizeMerchant = vi.fn();
    await mount([row("loan", "CAR FINANCE", { kind: "loan_payment" })], { onCategorizeMerchant });
    const press = (label: string) => act(async () => [...container!.querySelectorAll("button")].find((button) => button.textContent?.startsWith(label))!.click());
    await press("Transport");
    await press("Sort it");
    expect(onCategorizeMerchant).toHaveBeenCalledWith("CAR FINANCE", { category: "transport", kind: "loan_payment", beneficiary: { type: "household" } });
  });

  it("picks categories and members from the keyboard before committing one merchant", async () => {
    const { onCategorizeMerchant } = await mount([row("current", "UNKNOWN SHOP", { amount: 2_000 })]);
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "3" })));
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "s" })));
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })));

    expect(onCategorizeMerchant).toHaveBeenCalledWith("UNKNOWN SHOP", {
      category: "dining",
      beneficiary: { type: "member", memberId: "sara" },
      kind: "expense",
    });
  });

  it("shows transfer candidates before merchant naming", async () => {
    const debit = row("debit", "FT TO CARD", { amount: 75_000, account: "NTB Current" });
    const credit = row("credit", "PAYMENT RECEIVED", {
      amount: 75_000,
      account: "HSBC Visa",
      direction: "credit",
      kind: "account_credit",
      category: "uncategorized",
      beneficiary: { type: "unassigned" },
    });
    const onConfirmTransfer = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root?.render(
      <SortView
        queue={reviewQueue([row("merchant", "UNKNOWN SHOP", { amount: 2_000 })])}
        transferCandidates={[{ debit, credit, daysApart: 1 }]}
        members={members}
        accounts={[]}
        allTransactions={[debit, credit]}
        money={(value) => `LKR ${value}`}
        undoLabel=""
        onCategorizeMerchant={vi.fn()}
        onCategorizeMerchants={vi.fn()}
        onSaveSplit={vi.fn()}
        onAdjustSplit={vi.fn()}
        onConfirmTransfer={onConfirmTransfer}
        onRejectTransfer={vi.fn()}
        onUndo={vi.fn()}
      />,
    ));

    expect(container.textContent).toContain("Looks like your own money moving");
    expect(container.textContent).not.toContain("UNKNOWN SHOP");
    await act(async () => container?.querySelector<HTMLButtonElement>("button")?.click());
    expect(onConfirmTransfer).toHaveBeenCalledWith("debit", "credit");
  });

  it("says what is different about a bank fee and a cancelled charge", async () => {
    const debit = row("debit", "MB:deposit", { amount: 75_025 });
    const credit = row("credit", "CEFTS deposit", { amount: 75_000, account: "Joint", direction: "credit", kind: "account_credit" });
    const show = (pair: { fee?: number; reversal?: true }) => act(async () => root?.render(
      <SortView
        queue={[]}
        transferCandidates={[{ debit, credit, daysApart: 1, ...pair }]}
        members={members}
        money={(value) => `LKR ${value}`}
        undoLabel=""
        onCategorizeMerchant={vi.fn()}
        onCategorizeMerchants={vi.fn()}
        onSaveSplit={vi.fn()}
        onAdjustSplit={vi.fn()}
        onConfirmTransfer={vi.fn()}
        onRejectTransfer={vi.fn()}
        onUndo={vi.fn()}
      />,
    ));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await show({ fee: 25 });
    expect(container.textContent).toContain("LKR 25 more went out than came in, usually the bank\u2019s fee.");
    expect(container.textContent).not.toContain("Same amount");
    expect(container.textContent).toContain("Yes, one transfer");

    await show({ reversal: true });
    expect(container.textContent).toContain("Looks like a charge that was cancelled");
    expect(container.textContent).toContain("Same place, same amount, 1 day apart. If you got it all back it is not spending, and counting it would add LKR 75025 to Jul 2026.");
    expect(container.textContent).not.toContain("your own money");
    expect(container.textContent).toContain("Yes, it was cancelled");
  });

  describe("with several transfers to check", () => {
    const pairOf = (name: string) => ({
      debit: row(`${name}-out`, `${name} OUT`),
      credit: row(`${name}-in`, `${name} IN`, { direction: "credit", kind: "account_credit", account: "Joint" }),
      daysApart: 0,
    });
    const answers: string[] = [];
    let sync: (names: string[]) => void = () => {};

    /** Answers and undo change the list in the same update, as the app does. */
    function Household({ names }: { names: string[] }) {
      const [pairs, setPairs] = useState(() => names.map(pairOf));
      const [before, setBefore] = useState<typeof pairs | null>(null);
      sync = (next) => setPairs(next.map(pairOf));
      const answer = (word: string) => (debitId: string) => {
        answers.push(`${word} ${debitId}`);
        setBefore(pairs);
        setPairs(pairs.filter((pair) => pair.debit.id !== debitId));
      };
      return (
        <SortView
          queue={[]}
          transferCandidates={pairs}
          members={members}
          money={(value) => `LKR ${value}`}
          undoLabel={before ? "Answer" : ""}
          onCategorizeMerchant={vi.fn()}
          onCategorizeMerchants={vi.fn()}
          onSaveSplit={vi.fn()}
          onAdjustSplit={vi.fn()}
          onConfirmTransfer={answer("yes")}
          onRejectTransfer={answer("no")}
          onUndo={() => {
            if (before) setPairs(before);
            setBefore(null);
          }}
        />
      );
    }

    async function start(names: string[]) {
      answers.length = 0;
      container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
      await act(async () => root?.render(<Household names={names} />));
    }

    const button = (name: string) => [...container!.querySelectorAll<HTMLButtonElement>("button")]
      .find((item) => (item.getAttribute("aria-label") ?? item.textContent) === name)!;
    const press = (name: string) => act(async () => button(name).click());
    const shown = () => [
      container!.querySelector("h1")!.textContent,
      container!.querySelector(".sort-transfer-nav > span")?.textContent ?? "",
      container!.querySelector(".sort-transfer-leg small")!.textContent!.replace(/^.*\u201C(.*) OUT.*$/, "$1"),
    ];

    it("says how many there are and moves both ways without answering", async () => {
      await start(["ONE", "TWO", "THREE"]);
      expect(shown()).toEqual(["3 things to check", "1 of 3", "ONE"]);
      expect(button("Previous question").disabled).toBe(true);

      await press("Next question");
      await press("Next question");
      expect(shown()).toEqual(["3 things to check", "3 of 3", "THREE"]);
      expect(button("Next question").disabled).toBe(true);

      await press("Previous question");
      expect(shown()).toEqual(["3 things to check", "2 of 3", "TWO"]);
      await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" })));
      expect(shown()).toEqual(["3 things to check", "1 of 3", "ONE"]);
      expect(answers).toEqual([]);
    });

    it("answers the pair on screen, moves to the next, and undo brings it back", async () => {
      await start(["ONE", "TWO", "THREE"]);
      await press("Next question");
      await press("No, two separate things");
      expect(answers).toEqual(["no TWO-out"]);
      expect(shown()).toEqual(["2 left to check", "3 of 3", "THREE"]);
      expect(document.activeElement).toBe(container!.querySelector("h1"));

      await press("Previous question");
      await press("Undo last");
      expect(shown()).toEqual(["3 things to check", "2 of 3", "TWO"]);
      expect(button("Undo last")).toBeUndefined();

      await press("Yes, one transfer");
      await press("Yes, one transfer");
      expect(answers).toEqual(["no TWO-out", "yes TWO-out", "yes THREE-out"]);
      expect(shown()).toEqual(["Last one to check", "3 of 3", "ONE"]);
      expect(button("Next question")).toBeUndefined();
    });

    it("says when the last one is answered, and can still take it back", async () => {
      await start(["ONE", "TWO"]);
      await press("Yes, one transfer");
      await press("No, two separate things");
      expect(container!.querySelector(".sort-checked")!.textContent).toBe("That was the last one. All 2 are checked.");
      expect(container!.querySelector("h1")!.textContent).toBe("All sorted");

      await press("Undo last");
      expect(container!.querySelector(".sort-checked")).toBeNull();
      expect(shown()).toEqual(["Last one to check", "2 of 2", "TWO"]);
    });

    it("keeps the same pair on screen when another device answers an earlier one", async () => {
      await start(["ONE", "TWO", "THREE"]);
      await press("Next question");
      await act(async () => sync(["TWO", "THREE"]));
      expect(shown()).toEqual(["2 things to check", "1 of 2", "TWO"]);

      await act(async () => sync(["TWO"]));
      expect(shown()).toEqual(["One thing to check", "", "TWO"]);
    });
  });

  it("offers a remembered ratio and reconciles the current charge exactly", async () => {
    const priorOne = row("prior-one", "ARPICO SUPERCENTRE", { classificationLocked: false, category: "food", beneficiary: { type: "household" }, split: { mine: 7, of: 10 } });
    const priorTwo = row("prior-two", "ARPICO SUPERCENTRE", { date: "2026-07-20", classificationLocked: false, category: "food", beneficiary: { type: "household" }, split: { mine: 7, of: 10 } });
    const current = row("current", "ARPICO SUPERCENTRE");
    const onSaveSplit = vi.fn();
    const { onCategorizeMerchants } = await mount([priorOne, priorTwo, current], { onSaveSplit });

    expect(container?.textContent).toContain("Split it that way");
    expect(container?.textContent).toContain("Adds up to");
    expect(container?.textContent).toContain("exact");
    expect(container?.textContent).toContain("3 older ones in your history get corrected too.");
    await act(async () => {
      [...(container?.querySelectorAll<HTMLButtonElement>("button") ?? [])]
        .find((button) => button.textContent?.includes("Split it that way"))?.click();
    });
    expect(onSaveSplit).toHaveBeenCalledWith("current", { mine: 7, of: 10 });
    expect(onCategorizeMerchants).toHaveBeenCalledTimes(1);
  });
});
