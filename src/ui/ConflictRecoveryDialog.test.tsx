import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HouseholdConflict } from "../app/useHouseholdSession";
import type { Transaction } from "../domain/types";
import { emptyData } from "../storage/schema";
import { ConflictRecoveryDialog } from "./ConflictRecoveryDialog";

function payment(id: string, patch: Partial<Transaction> = {}): Transaction {
  return {
    id, date: "2026-03-10", description: `SYNTHETIC ${id.toUpperCase()}`, amount: 1250, category: "uncategorized",
    beneficiary: { type: "unassigned" }, account: "TEST 0001", note: "", source: "imported", direction: "debit", kind: "expense", ...patch,
  };
}

function conflict(mine: Transaction[], theirs: Transaction[]): HouseholdConflict {
  const [local, remote] = [{ ...emptyData(), transactions: mine }, { ...emptyData(), transactions: theirs }];
  const ids = [...new Set([...mine, ...theirs].map((item) => item.id))];
  return { local, remote, basis: remote, records: ids.map((id) => ({ collection: "transactions" as const, id })) };
}

function button(container: HTMLElement, label: string): HTMLButtonElement {
  const match = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent?.trim() === label,
  );
  if (!match) throw new Error(`Could not find the "${label}" button.`);
  return match;
}

describe("ConflictRecoveryDialog", () => {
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

  async function render(shown: HouseholdConflict, onResolve: (choice: "keep-local" | "keep-remote") => void = vi.fn()) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root?.render(<ConflictRecoveryDialog conflict={shown} onResolve={onResolve} />));
    return container;
  }

  it("shows the payment and only what differs, and routes each choice", async () => {
    const onResolve = vi.fn();
    const view = await render(conflict([payment("a", { category: "food" })], [payment("a", { category: "dining" })]), onResolve);
    expect(view.textContent).toContain("The same payment was changed twice");
    const [entry] = view.querySelectorAll(".conflict-list li");
    expect(entry?.textContent).toMatch(/^SYNTHETIC AYours [^,]+Other device [^,]+$/);
    expect(entry?.textContent).not.toContain("1,250");

    await act(async () => button(view, "Keep mine").click());
    expect(onResolve).toHaveBeenLastCalledWith("keep-local");
    await act(async () => button(view, "Use the other device’s").click());
    expect(onResolve).toHaveBeenLastCalledWith("keep-remote");
  });

  it("says when one side deleted it", async () => {
    const view = await render(conflict([], [payment("a", { note: "for the wedding" })]));
    expect(view.textContent).toContain("Yours Deleted");
    expect(view.textContent).toContain("“for the wedding”");
  });

  it("keeps a long list short", async () => {
    const many = (note: string) => Array.from({ length: 9 }, (_, index) => payment(`p${index}`, { note }));
    const view = await render(conflict(many("x"), many("y")));
    expect(view.textContent).toContain("9 payments were changed twice");
    expect(view.textContent).toContain("and 5 more");
  });

  it("keeps what is already saved on Escape", async () => {
    const onResolve = vi.fn();
    const view = await render(conflict([payment("a", { note: "x" })], [payment("a")]), onResolve);
    await act(async () => {
      view.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onResolve).toHaveBeenCalledExactlyOnceWith("keep-remote");
  });
});
