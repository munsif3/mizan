import { afterEach, describe, expect, it, vi } from "vitest";
import { alertText, clear, click, hasButton, heading, show as display, text, type } from "../../tests/fixtures/screen";
import type { Phone, PhoneReading } from "../app/usePhone";
import type { PhoneEntry, PhoneGap } from "../domain/phoneTexts";
import type { Account } from "../domain/types";
import { PhoneCard, PhoneQuestion } from "./PhoneCard";
import { PhoneModal } from "./PhoneModal";

afterEach(clear);

const key = { bank: "NTB", type: "account", ending: "2222" } as const;
const gap = (id: string, cents: number, extra: Partial<PhoneGap> = {}): PhoneGap => ({
  ...key, id, direction: "out", cents, currency: "LKR", after: "2026-12-12", before: "2026-12-18", approximate: false,
  otherSideId: null, noticed: false, answer: null, ...extra,
});
const entry: PhoneEntry = {
  ...key, id: "e", at: Date.now(), date: "2026-12-10", cents: 1_200_000, currency: "LKR", settledCents: 1_200_000, settledCurrency: "LKR",
  direction: "out", kind: "purchase", place: "EXAMPLE PHARMACY", pairId: null, reversesId: null,
};
const reading = (extra: Partial<PhoneReading> = {}): PhoneReading => ({
  report: {
    entries: [entry], missing: [],
    accounts: [{ ...key, currency: "LKR", lastTextAt: Date.now(), lastBalanceAt: Date.now(), count: 1 }],
    banks: [{ bank: "NTB", lastTextAt: Date.now(), unreadAt: [] }],
  },
  links: new Map([["NTB|account|2222", { id: "s", label: "Savings" } as Account]]), month: "2026-12", now: { waiting: [entry], spentCents: 1_200_000, sentCents: 0, unpriced: 0 },
  questions: [], unrecorded: [], neverCharged: () => [], fills: () => [], ...extra,
});
function phone(extra: Partial<Phone> = {}): Phone {
  return {
    status: { texts: "allowed", alertFromCents: 400_000, openedFromAlert: false }, problem: "", reading: reading(),
    refresh: vi.fn(async () => undefined), allowTexts: vi.fn(async () => undefined), openSettings: vi.fn(),
    answer: vi.fn(async () => undefined), setAlertFrom: vi.fn(async () => undefined), setNotOurs: vi.fn(async () => undefined), ...extra,
  };
}
const money = (value: number) => `LKR ${value.toLocaleString("en-US")}`;
const show = (value: Phone, hidden = false) => display(
  <>
    <PhoneQuestion phone={value} money={money} hidden={hidden} onOpen={vi.fn()} />
    <PhoneCard phone={value} money={money} hidden={hidden} onOpen={vi.fn()} />
  </>,
);

describe("phone cards", () => {
  it("asks for permission in plain words before reading anything", async () => {
    const value = phone({ status: { texts: "not-allowed", alertFromCents: 0, openedFromAlert: false }, reading: null });
    await show(value);
    await click("Allow bank texts");
    expect(value.allowTexts).toHaveBeenCalledOnce();
    await click("Android didn't ask?");
    expect(value.openSettings).toHaveBeenCalledOnce();
  });

  it("says so when it cannot read the texts instead of looking calm", async () => {
    await show(phone({ problem: "unreadable", reading: null }));
    expect(heading()).toBe("Your bank texts could not be read.");
    await show(phone({ problem: "outdated", reading: null }));
    expect(heading()).toContain("Update the Mizan app");
    const report = { ...reading().report, banks: [{ bank: "Seylan", lastTextAt: Date.now(), unreadAt: [Date.now()] }] };
    await show(phone({ reading: reading({ report }) }));
    expect(text()).toContain("1 Seylan text could not be read.");
  });

  it("shows one question, counts at most two more, and records the answer", async () => {
    const value = phone({ reading: reading({ questions: [gap("a", 4_000_000), gap("b", 3_000_000), gap("c", 2_000_000), gap("d", 1_500_000)] }) });
    await show(value);
    expect(heading()).toBe("LKR 40,000 left NTB account ending 2222.");
    expect(hasButton("2 more like this")).toBe(true);
    await click("I don't");
    expect(value.answer).toHaveBeenCalledWith("a", "unknown");
    await click("I know this one");
    await click("Undo");
    expect(value.answer).toHaveBeenLastCalledWith("a", null);
  });

  it("calls months without a text a total, not one payment", async () => {
    await show(phone({ reading: reading({ questions: [gap("a", 70_000_000, { after: "2026-03-11", before: "2026-11-05" })] }) }));
    expect(heading()).toBe("NTB account ending 2222 went down by LKR 700,000 in all.");
    expect(text()).toContain("not one payment");
  });

  it("keeps an unrecognised one in view with what to do about it", async () => {
    await show(phone({ reading: reading({ questions: [gap("a", 4_000_000, { answer: "unknown" })] }) }));
    expect(text()).toContain("Call NTB on the number printed on your card");
    expect(hasButton("It's sorted out")).toBe(true);
  });

  it("says when an answer was not saved", async () => {
    await show(phone({ answer: vi.fn(async () => { throw new Error("x"); }), reading: reading({ questions: [gap("a", 4_000_000)] }) }));
    await click("I know this one");
    expect(alertText()).toContain("not saved");
  });

  it("says when a text account is not matched yet, since nothing large there can be asked about", async () => {
    await show(phone());
    expect(text()).not.toContain("matched to Mizan");
    await show(phone({ reading: reading({ links: new Map() }) }));
    expect(text()).toContain("1 account isn't matched to Mizan yet");
  });

  it("shows no amounts in private mode", async () => {
    await show(phone({ reading: reading({ questions: [gap("a", 4_000_000)] }) }), true);
    expect(text()).not.toMatch(/40,000|12,000/);
  });
});

describe("PhoneModal", () => {
  it("lists what is waiting and links an account it could not place", async () => {
    const onLink = vi.fn();
    const onAdd = vi.fn();
    const value = phone({ reading: reading({ links: new Map() }) });
    await display(<PhoneModal phone={value} accounts={[{ id: "s", label: "Savings" } as Account]} money={money} currencyMoney={(amount, currency) => `${currency} ${amount}`} hidden={false} onLink={onLink} onAdd={onAdd} onClose={vi.fn()} />);
    expect(text()).toContain("EXAMPLE PHARMACY");
    await type("Which account is NTB account ending 2222?", "s");
    expect(onLink).toHaveBeenCalledWith("s", "NTB ACCOUNT 2222");
    await type("Which account is NTB account ending 2222?", "new");
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ ...key, currency: "LKR" }));
    expect(onLink).toHaveBeenCalledTimes(1);
    await type("Ask me about movements from", "50000");
    expect(value.setAlertFrom).toHaveBeenCalledWith(5_000_000);
  });

  it("leaves out an account that is not theirs, and brings it back", async () => {
    const open = async (notOurs?: string[]) => {
      const onLink = vi.fn();
      const value = phone({ reading: reading({ links: new Map(), report: { ...reading().report, notOurs } }) });
      await display(<PhoneModal phone={value} accounts={[]} money={money} currencyMoney={(amount, currency) => `${currency} ${amount}`} hidden={false} onLink={onLink} onAdd={vi.fn()} onClose={vi.fn()} />);
      return { value, onLink };
    };
    await open();
    expect(text()).not.toContain("Not ours");
    const { value, onLink } = await open(["People's|account|77"]);
    await type("Which account is NTB account ending 2222?", "not-ours");
    expect(value.setNotOurs).toHaveBeenCalledWith("NTB|account|2222", true);
    expect(onLink).not.toHaveBeenCalled();
    expect(text()).toContain("People's account ending 77Not yours, so its texts are left out");
    await click("Bring back");
    expect(value.setNotOurs).toHaveBeenLastCalledWith("People's|account|77", false);
  });
});
