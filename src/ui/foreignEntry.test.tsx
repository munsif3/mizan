// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Account } from "../domain/types";
import { CsvImportModal } from "./CsvImportModal";
import type { ImportResult } from "./ImportModal";
import { ManualModal } from "./ManualModal";

const account = (id: string, label: string, currency: string): Account => ({ id, label, currency, owner: "alex", beneficiaryDefault: "household", match: [] });
const accounts = [account("card", "Everyday Card", "LKR"), account("usd", "Dollar Account", "USD")];
const members = [{ id: "alex", name: "Alex", color: "#5b8cff", portions: [] }];

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const field = (label: string) => [...document.querySelectorAll("label")].find((item) => item.querySelector("span")?.textContent === label)
  ?.querySelector<HTMLInputElement | HTMLSelectElement>("input, select");
const button = (text: RegExp) => [...document.querySelectorAll("button")].find((item) => text.test(item.textContent ?? ""))!;
async function fill(control: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), "value")!.set!.call(control, value);
    control.dispatchEvent(new Event(control instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
const press = (text: RegExp) => act(async () => button(text).click());

describe("a CSV or mapped statement", () => {
  const rows = [["Date", "Description", "Amount"], ["05/03/2031", "BOOKSHOP", "12.50"]];
  const show = async (props: Partial<Parameters<typeof CsvImportModal>[0]> = {}) => {
    const onImport = vi.fn();
    await act(async () => root.render(
      <CsvImportModal file={new File([""], "statement (1).csv")} extractedRows={rows} presets={{}} accounts={accounts}
        onImport={onImport} onSavePreset={() => {}} onClose={() => {}} {...props} />,
    ));
    return onImport;
  };

  it("asks which account it is for, and its file name leaves no trace", async () => {
    const onImport = await show();
    expect(button(/^Import 1/).disabled).toBe(true);
    await fill(field("Account")!, "card");
    await press(/^Import 1/);
    expect(onImport).toHaveBeenCalledWith([expect.objectContaining({ account: "Everyday Card", amount: 12.5 })], 0, "card");
  });

  it("does not ask when it was started from an account", async () => {
    const onImport = await show({ scopedAccountId: "card" });
    expect(field("Account")!.disabled).toBe(true);
    await press(/^Import 1/);
    expect(onImport.mock.calls[0]![2]).toBe("card");
  });

  it("goes by the file's own account column unless told otherwise", async () => {
    const onImport = await show({ extractedRows: [["Date", "Description", "Amount", "Account"], ["05/03/2031", "BOOKSHOP", "12.50", "XX 1111"]] });
    await press(/^Import 1/);
    expect(onImport).toHaveBeenCalledWith([expect.objectContaining({ account: "XX 1111" })], 0, undefined);
  });

  it("asks for the rate of dollar rows instead of adding them as rupees", async () => {
    const held = { account: "Dollar Account", currency: "USD", transactions: [] };
    const result: ImportResult = { imported: 0, duplicates: 0, needsReview: 0, failures: [], held: [held] };
    const onImportHeld = vi.fn(() => ({ ...result, imported: 1, held: [] }));
    await show({ scopedAccountId: "usd", onImport: () => result, onImportHeld, householdCurrency: "LKR", fxRates: { USD: 300 } });
    await press(/^Import 1/);
    expect(field("LKR for 1 USD")!.value).toBe("300");
    await press(/^Add at this rate/);
    expect(onImportHeld).toHaveBeenCalledWith(held, 300, result);
    expect(document.body.textContent).toContain("Imported 1");
  });
});

describe("a payment typed by hand", () => {
  const show = async (fxRates: Record<string, number> = {}) => {
    const onAdd = vi.fn();
    await act(async () => root.render(
      <ManualModal accounts={accounts} members={members} customCategories={[]} counterparties={[]}
        householdCurrency="LKR" fxRates={fxRates} onAdd={onAdd} onClose={() => {}} />,
    ));
    await fill(document.querySelector<HTMLInputElement>('[aria-label="Amount"]')!, "100");
    await fill(document.querySelector<HTMLInputElement>('[aria-label="Description"]')!, "Subscription");
    return onAdd;
  };
  const choose = (id: string) => fill(document.querySelector<HTMLSelectElement>('[aria-label="Account"]')!, id);

  it("on a dollar account carries the rate it is worth", async () => {
    const onAdd = await show({ USD: 300 });
    expect(field("LKR for 1 USD")).toBeUndefined();
    await choose("usd");
    await fill(field("LKR for 1 USD")!, "310");
    await press(/^Add transaction/);
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ amount: 100, accountId: "usd", foreign: { currency: "USD", rate: 310 } }));
  });

  it("is not added without a rate, and needs none in the household's own currency", async () => {
    const onAdd = await show();
    await choose("usd");
    await act(async () => document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(onAdd).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("1 USD");
    await choose("card");
    await press(/^Add transaction/);
    expect(onAdd.mock.calls[0]![0]).not.toHaveProperty("foreign");
  });
});
