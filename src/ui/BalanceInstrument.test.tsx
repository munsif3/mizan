import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { readPromise } from "../domain/promise";
import { computeMonthSummary, type MonthSummary } from "../domain/summary";
import { emptyData } from "../storage/schema";
import { BalanceInstrument, balanceInstrumentTilt } from "./BalanceInstrument";

function summaryFixture(): MonthSummary {
  const data = emptyData();
  data.settings.currency = "LKR";
  data.settings.locale = "en-LK";
  data.settings.members = [{
    id: "alex",
    name: "Alex",
    color: "#14483a",
    portions: [{
      id: "income",
      label: "Income",
      amount: 600_000,
      currency: "LKR",
      taxRate: 0,
      taxWithheld: true,
      window: null,
      schedule: { frequency: "monthly" },
      budgetTreatment: "ordinary",
    }],
  }];
  data.transactions = [{
    id: "groceries",
    date: "2026-07-10",
    description: "GROCERIES",
    amount: 20_000,
    category: "food",
    beneficiary: { type: "member", memberId: "alex" },
    account: "Alex Card",
    note: "",
    source: "imported",
    direction: "debit",
    kind: "expense",
  }];
  return computeMonthSummary(data, "2026-07", new Date(2026, 6, 15));
}

describe("BalanceInstrument", () => {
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

  it("uses the exact saved-versus-promised tilt formula and clamps at seven degrees", () => {
    expect(balanceInstrumentTilt(178_400, 223_000)).toBeCloseTo(4);
    expect(balanceInstrumentTilt(0, 223_000)).toBe(7);
    expect(balanceInstrumentTilt(500_000, 223_000)).toBe(-7);
    expect(balanceInstrumentTilt(50_000, 0)).toBe(0);
  });

  // The verdict is worked out from the figures, so a changed figure needs a fresh one.
  const judged = (overrides: Partial<MonthSummary>, promise: Partial<Parameters<typeof readPromise>[0]>): MonthSummary => {
    const summary = { ...summaryFixture(), targetSaveRate: 25, ...overrides };
    return { ...summary, promise: readPromise({ income: summary.incomeTotal, saved: summary.projectedSaved, targetSaveRate: summary.targetSaveRate, missingPay: [], unsorted: 0, ...promise }) };
  };

  async function render(overrides: Partial<MonthSummary>, props: { hasActivity?: boolean; hidden?: boolean; promise?: Partial<Parameters<typeof readPromise>[0]> } = {}) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root?.render(
      <BalanceInstrument
        summary={judged(overrides, props.promise ?? {})}
        hasActivity={props.hasActivity ?? true}
        money={(value) => `LKR ${value.toLocaleString("en")}`}
        financialValuesHidden={props.hidden ?? false}
      />,
    ));
    return container;
  }
  const words = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, " ");

  it("weighs what is saved against what was promised and says how far apart they are", async () => {
    const view = await render({ projectedSaved: 120_000 });
    expect(words(view.querySelector("h1"))).toBe("LKR 30,000 short of your promise");
    expect(words(view.querySelector(".saved"))).toBe("On pace to saveLKR 120,000");
    expect(words(view.querySelector(".promised"))).toBe("You promisedLKR 150,000");
    const beam = view.querySelector<HTMLElement>(".balance-instrument-beam");
    expect(beam?.style.getPropertyValue("--balance-tilt")).toBe("4deg");
    expect(beam?.style.getPropertyValue("--balance-counter-tilt")).toBe("-4deg");
  });

  it("only calls a finished month saved", async () => {
    const view = await render({ projectedSaved: 180_000, isCurrentMonth: false });
    expect(words(view.querySelector("h1"))).toBe("LKR 30,000 ahead of your promise");
    expect(words(view.querySelector(".saved"))).toBe("SavedLKR 180,000");
    expect(view.textContent).not.toContain("so far");
  });

  it("does not weigh a month with nothing in it", async () => {
    const view = await render({ projectedSaved: 0 }, { hasActivity: false });
    expect(words(view.querySelector("h1"))).toBe("July 2026 hasn't been measured yet.");
    expect(view.querySelector(".balance-instrument-beam")).toBeNull();
  });

  it("gives no verdict, and does not tilt, while the missing answers could change it", async () => {
    const view = await render({ projectedSaved: 120_000, isCurrentMonth: false }, { promise: { unsorted: 40_000 } });
    expect(words(view.querySelector("h1"))).toBe("Not known yet whether July kept your promise");
    expect(view.querySelector(".balance-instrument-beam")).toBeNull();
  });

  it("says a verdict that already holds is only a bound while someone's pay is missing", async () => {
    const missingPay = [{ memberId: "robin", name: "Robin", currency: "", arrived: 10_000 }];
    const ahead = await render({ projectedSaved: 180_000, isCurrentMonth: false }, { promise: { missingPay } });
    expect(words(ahead.querySelector("h1"))).toBe("At least LKR 30,000 ahead of your promise");
    await act(async () => root?.unmount());
    container?.remove();
    const short = await render({ projectedSaved: 120_000, isCurrentMonth: false }, { promise: { missingPay } });
    expect(words(short.querySelector("h1"))).toBe("Up to LKR 30,000 short of your promise");
  });

  it("hides every amount in privacy mode", async () => {
    const view = await render({ projectedSaved: 120_000 }, { hidden: true });
    expect(view.textContent).not.toMatch(/\d{2}/);
  });
});
