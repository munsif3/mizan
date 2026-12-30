import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { convertAtRate } from "../domain/fx";
import { detectIncomeCandidates } from "../domain/incomeMatch";
import { resolveMonthIncome } from "../domain/income";
import type { Account, IncomePortion, Member, Transaction } from "../domain/types";
import { IncomeConfirmModal } from "./IncomeConfirmModal";

describe("IncomeConfirmModal currency resolution", () => {
  let container: HTMLDivElement | null = null;

  beforeAll(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    container?.remove();
    container = null;
  });

  it("stores a native USD credit as a converted household receipt", async () => {
    const portion: IncomePortion = {
      id: "usd",
      label: "USD portion",
      amount: 1500,
      currency: "USD",
      taxRate: 15,
      taxWithheld: false,
      window: null,
      schedule: { frequency: "monthly" },
      budgetTreatment: "ordinary",
    };
    const members: Member[] = [{ id: "sara", name: "Sara", color: "#ff80b5", portions: [portion] }];
const accounts: Account[] = [{ id: "rfc", label: "NTB RFC - Sara", currency: "LKR", owner: "sara", beneficiaryDefault: "review", match: [] }];
    const transaction: Transaction = {
      id: "salary",
      date: "2026-06-24",
      description: "Inward TT STP 2026062400000001",
      amount: 1450.3,
      category: "uncategorized",
      beneficiary: { type: "unassigned" },
      account: "NTB RFC - Sara",
      accountId: "rfc",
      note: "",
      source: "imported",
      direction: "credit",
      kind: "account_credit",
    };
    const fxRates = { USD: 332 };
    const item = resolveMonthIncome(members, [], "LKR", fxRates, "2026-06", new Date(2026, 5, 24)).items[0]!;
    const candidate = detectIncomeCandidates(members, [transaction], accounts, [], "LKR", fxRates, "2026-06")[0]!;
    const onSave = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <IncomeConfirmModal
          item={item}
          candidate={candidate}
          accounts={accounts}
          householdCurrency="LKR"
          fxRates={fxRates}
          locale="en-LK"
          money={(value) => `LKR ${value}`}
          currencyMoney={(value, currency) => `${currency} ${Math.round(value).toLocaleString("en-US")}`}
          onSave={onSave}
          onRemove={() => {}}
          onClose={() => {}}
        />,
      );
    });

    expect(container.textContent).toContain("Amount received (USD)");
    expect(container.textContent).toContain("USD 1,450");
    expect(container.textContent).toContain("LKR 481499.6");
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="Currency received"]')?.value).toBe("USD");

    const confirm = [...container.querySelectorAll("button")].find((button) => button.textContent === "Confirm income")!;
    await act(async () => confirm.click());

    expect(onSave).toHaveBeenCalledWith([
      expect.objectContaining({
        receivedAmount: 1450.3,
        receivedCurrency: "USD",
        fxRate: 332,
        transactionId: "salary",
        label: "USD portion",
        taxRate: 15,
        taxWithheld: false,
        budgetTreatment: "ordinary",
      }),
    ]);
    expect(onSave.mock.calls[0]?.[0][0]?.amount).toBeCloseTo(481499.6, 6);

    const currencySelect = container.querySelector<HTMLSelectElement>('select[aria-label="Currency received"]')!;
    await act(async () => {
      currencySelect.value = "LKR";
      currencySelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.textContent).toContain("Amount received (LKR)");
    await act(async () => confirm.click());
    expect(onSave.mock.calls[1]?.[0][0]).toMatchObject({ amount: 1450.3, transactionId: "salary" });
    expect(onSave.mock.calls[1]?.[0][0]?.receivedCurrency).toBeUndefined();
    await act(async () => root.unmount());
  });

  it("does not apply the rate twice when a dollar receipt is linked to a converted credit", async () => {
    const portion: IncomePortion = {
      id: "usd", label: "USD pay", amount: 2000, currency: "USD", taxRate: 0, taxWithheld: true, window: null,
      schedule: { frequency: "monthly" }, budgetTreatment: "ordinary",
    };
    const members: Member[] = [{ id: "alex", name: "Alex", color: "#ff80b5", portions: [portion] }];
    const accounts: Account[] = [{ id: "usd", label: "Alex USD", currency: "USD", owner: "alex", beneficiaryDefault: "review", match: [] }];
    const credit = convertAtRate({
      id: "credit", date: "2026-12-25", description: "SALARY", amount: 2000, category: "uncategorized", beneficiary: { type: "unassigned" },
      account: "Alex USD", accountId: "usd", note: "", source: "imported", direction: "credit", kind: "account_credit",
    }, "USD", 310, "LKR");
    const receipt = {
      id: "rcpt_2026-12_alex_usd", month: "2026-12", memberId: "alex", portionId: "usd",
      amount: 600_000, receivedAmount: 2000, receivedCurrency: "USD", fxRate: 300,
    };
    const item = resolveMonthIncome(members, [receipt], "LKR", { USD: 300 }, "2026-12", new Date(2026, 11, 28)).items[0]!;
    const onSave = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(
      <IncomeConfirmModal
        item={item} alternatives={[credit]} accounts={accounts} householdCurrency="LKR" fxRates={{ USD: 300 }}
        money={(value) => `LKR ${value}`} currencyMoney={(value, currency) => `${currency} ${value}`}
        onSave={onSave} onRemove={() => {}} onClose={() => {}}
      />,
    ));
    const select = container.querySelector("select")!;
    expect(select.textContent).toContain("LKR 620000");
    await act(async () => {
      select.value = "credit";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => [...container!.querySelectorAll("button")].find((button) => button.textContent === "Save changes")!.click());
    expect(onSave.mock.calls[0]?.[0]).toEqual([expect.objectContaining({ amount: 620_000, transactionId: "credit" })]);
    await act(async () => root.unmount());
  });

  it("uses edit-specific actions for an existing income confirmation", async () => {
    const portion: IncomePortion = {
      id: "salary",
      label: "Salary",
      amount: 1000,
      currency: "LKR",
      taxRate: 0,
      taxWithheld: true,
      window: null,
      schedule: { frequency: "monthly" },
      budgetTreatment: "ordinary",
    };
    const members: Member[] = [{ id: "sara", name: "Sara", color: "#ff80b5", portions: [portion] }];
    const receipt = {
      id: "rcpt_2026-07_salary",
      month: "2026-07",
      memberId: "sara",
      portionId: "salary",
      amount: 1000,
    };
    const item = resolveMonthIncome(members, [receipt], "LKR", {}, "2026-07", new Date(2026, 6, 15)).items[0]!;
    const onRemove = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <IncomeConfirmModal
          item={item}
          householdCurrency="LKR"
          money={(value) => `LKR ${value}`}
          onSave={() => {}}
          onRemove={onRemove}
          onClose={() => {}}
        />,
      );
    });

    expect(container.textContent).toContain("Save changes");
    expect(container.textContent).toContain("Delete income confirmation");
    expect(container.textContent).not.toContain("Confirm income");
    const deleteButton = [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Delete income confirmation")!;
    await act(async () => deleteButton.click());
    expect(onRemove).not.toHaveBeenCalled();
    expect(container.textContent).toContain("no longer be confirmed for Jul 2026");
    const confirmDelete = [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Delete confirmation")!;
    await act(async () => confirmDelete.click());
    expect(onRemove).toHaveBeenCalledOnce();
    await act(async () => root.unmount());
  });

  it("allocates one combined statement credit across salary and one-off bonus", async () => {
    const salary: IncomePortion = {
      id: "salary", label: "Salary", amount: 1000, currency: "LKR", taxRate: 0, taxWithheld: true,
      window: null, schedule: { frequency: "monthly" }, budgetTreatment: "ordinary",
    };
    const bonus: IncomePortion = {
      id: "bonus", label: "Annual bonus", amount: 500, currency: "LKR", taxRate: 0, taxWithheld: true,
      window: null, schedule: { frequency: "one_off", month: "2026-07" }, budgetTreatment: "protected",
    };
    const members: Member[] = [{ id: "sara", name: "Sara", color: "#ff80b5", portions: [salary, bonus] }];
    const items = resolveMonthIncome(members, [], "LKR", {}, "2026-07", new Date(2026, 6, 10)).items;
    const transaction: Transaction = {
      id: "combined", date: "2026-07-10", description: "SALARY AND BONUS", amount: 1500,
      category: "uncategorized", beneficiary: { type: "unassigned" }, account: "Salary account", accountId: "salary-account",
      note: "", source: "imported", direction: "credit", kind: "account_credit",
    };
    const accounts: Account[] = [{ id: "salary-account", label: "Salary account", currency: "LKR", owner: "sara", beneficiaryDefault: "review", match: [] }];
    const onSave = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <IncomeConfirmModal
          item={items.find((item) => item.portion.id === "salary")!}
          allocationItems={items}
          alternatives={[transaction]}
          accounts={accounts}
          householdCurrency="LKR"
          money={(value) => `LKR ${value}`}
          onSave={onSave}
          onRemove={() => {}}
          onClose={() => {}}
        />,
      );
    });

    const statementSelect = [...container.querySelectorAll("select")].find((select) => select.textContent?.includes("SALARY AND BONUS"))!;
    await act(async () => {
      statementSelect.value = "combined";
      statementSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const splitToggle = container.querySelector<HTMLInputElement>(".split-income-toggle input")!;
    await act(async () => splitToggle.click());
    const salaryInput = container.querySelector<HTMLInputElement>('input[aria-label="Allocation for Salary"]')!;
    const bonusInput = container.querySelector<HTMLInputElement>('input[aria-label="Allocation for Annual bonus"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(salaryInput, "1000");
      salaryInput.dispatchEvent(new Event("input", { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(bonusInput, "500");
      bonusInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const confirm = [...container.querySelectorAll("button")].find((button) => button.textContent === "Confirm income")!;
    expect(confirm.disabled).toBe(false);
    await act(async () => confirm.click());

    expect(onSave).toHaveBeenCalledWith([
      expect.objectContaining({ portionId: "salary", amount: 1000, transactionId: "combined", budgetTreatment: "ordinary" }),
      expect.objectContaining({ portionId: "bonus", amount: 500, transactionId: "combined", budgetTreatment: "protected" }),
    ]);
    await act(async () => root.unmount());
  });
});
