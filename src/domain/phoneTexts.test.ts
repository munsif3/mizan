import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  accountFromTexts,
  linkPhoneAccounts,
  neverCharged,
  phoneAccountId,
  phoneAccountText,
  phoneMonth,
  phoneQuestions,
  readPhoneReport,
  recordedEntries,
  textFills,
  withoutTextTwins,
  type PhoneEntry,
  type PhoneGap,
  type PhoneReport,
} from "./phoneTexts";
import type { Account, Transaction } from "./types";

// Written by the Android tests from made-up messages, so both halves agree on one shape.
const shared: unknown = JSON.parse(readFileSync("tests/fixtures/phone-report.json", "utf8"));

const account = (id: string, label: string, extra: Partial<Account> = {}): Account => ({
  id, label, owner: "member_a", beneficiaryDefault: "owner", match: [], ...extra,
});
const statement = (throughDate: string) => ({
  throughDate, confirmedAt: "2027-01-05T00:00:00.000Z", confirmedByUid: "uid", source: "statement" as const,
});

const card = account("card", "Example Amex 1111", { match: ["4000 00** **** 1111"] });
const dfcc = account("dfcc", "DFCC savings", { match: ["1000444444"] });
const peoples = account("peoples", "People's 5555");
const accounts = [card, dfcc, peoples];

let counter = 0;
const txn = (patch: Partial<Transaction>): Transaction => ({
  id: `txn_${(counter += 1)}`, date: "2026-12-02", description: "Example", amount: 1, category: "uncategorized",
  beneficiary: { type: "unassigned" }, account: "x", note: "", source: "imported", direction: "debit", kind: "expense", ...patch,
});
const entry = (patch: Partial<PhoneEntry>): PhoneEntry => ({
  id: `entry_${(counter += 1)}`, bank: "NTB", type: "card", ending: "1111", at: counter, date: "2026-12-02", cents: 100_000,
  currency: "LKR", settledCents: 100_000, settledCurrency: "LKR", direction: "out", kind: "purchase", place: "EXAMPLE",
  pairId: null, reversesId: null, ...patch,
});
const gap = (patch: Partial<PhoneGap>): PhoneGap => ({
  id: `gap_${(counter += 1)}`, bank: "DFCC", type: "account", ending: "4444", direction: "out", cents: 25_000_000, currency: "LKR",
  after: "2026-12-04", before: "2026-12-09", approximate: false, otherSideId: null, noticed: false, answer: null, ...patch,
});
const report = (patch: Partial<PhoneReport>): PhoneReport => ({ entries: [], missing: [], accounts: [], banks: [], ...patch });
const linksFor = (value: PhoneReport, list = accounts) =>
  linkPhoneAccounts([...value.accounts, ...value.entries, ...value.missing], list, "2026-12-28");

describe("the phone's report", () => {
  it("reads exactly what the Android app writes", () => {
    const value = readPhoneReport(shared)!;
    expect(value.entries.map((item) => [item.bank, item.kind, item.cents])).toEqual([
      ["NTB", "purchase", 580_000], ["NTB", "purchase", 2_000], ["DFCC", "transfer", 3_000_000],
      ["People's", "transfer", 3_000_000], ["People's", "cash", 1_200_000], ["DFCC", "other", 100_000], ["People's", "purchase", 50_000],
    ]);
    // The foreign purchase took its rupees from the balance, and the DFCC balance fell by more than its texts say.
    expect(value.entries[1]).toMatchObject({ currency: "USD", settledCents: 630_000, settledCurrency: "LKR" });
    expect(value.missing.map((item) => [item.bank, item.cents])).toEqual([["DFCC", 25_000_000], ["People's", 5_000]]);
    expect(value.banks.find((item) => item.bank === "Seylan")?.unreadAt).toHaveLength(1);
  });

  it("refuses a report it cannot read in full instead of losing a row", () => {
    const value = shared as PhoneReport;
    expect(readPhoneReport({ ...value, entries: [...value.entries, { ...value.entries[0], kind: "new-kind" }] })).toBeNull();
    expect(readPhoneReport({ ...value, entries: [{ ...value.entries[0], cents: 1.5 }] })).toBeNull();
    expect(readPhoneReport({ ...value, missing: undefined })).toBeNull();
    expect(readPhoneReport({ ...value, notOurs: [1] })).toBeNull();
    // An app from before accounts could be left out still works.
    expect(readPhoneReport({ ...value, notOurs: undefined })).not.toBeNull();
    expect(readPhoneReport(null)).toBeNull();
  });
});

describe("linkPhoneAccounts", () => {
  const key = { bank: "NTB", type: "card" as const, ending: "1111" };

  it("links by the printed ending, whichever way the household wrote it", () => {
    const links = linksFor(readPhoneReport(shared)!);
    expect(links.get("NTB|card|1111")?.id).toBe("card");
    expect(links.get("DFCC|account|4444")?.id).toBe("dfcc");
    expect(links.get("People's|account|5555")?.id).toBe("peoples");
    expect(links.size).toBe(3);
  });

  it("matches every account made from the texts to exactly the texts it came from", () => {
    const report = readPhoneReport(shared)!;
    const keys = report.accounts.filter((item) => item.ending);
    const made = keys.map((item, index) => accountFromTexts(`acc${index}`, item, []));
    const links = linkPhoneAccounts(keys, made, "2026-12-28");
    expect(keys.map((item) => links.get(phoneAccountId(item))?.id)).toEqual(made.map((item) => item.id));
    expect(made[0]).toMatchObject({ label: "NTB card ending 1111", owner: "unassigned", beneficiaryDefault: "review" });
  });

  it("gives the account an owner only when one person lives here", () => {
    const [key] = readPhoneReport(shared)!.accounts;
    const ana = { id: "ana", name: "Ana", color: "#123456", portions: [] };
    expect(accountFromTexts("acc", key!, [ana])).toMatchObject({ owner: "ana", beneficiaryDefault: "owner" });
    expect(accountFromTexts("acc", key!, [ana, { ...ana, id: "ben", name: "Ben" }]).owner).toBe("unassigned");
  });

  it("leaves two accounts with the same ending for the person to decide", () => {
    const twins = [account("a", "Card 1111"), account("b", "Old card 1111")];
    expect(linkPhoneAccounts([key], twins, "2026-12-28").size).toBe(0);
    twins[1] = { ...twins[1]!, match: [phoneAccountText(key)] };
    expect(linkPhoneAccounts([key], twins, "2026-12-28").get(phoneAccountId(key))?.id).toBe("b");
  });

  it("does not take another bank's account, an archived one, or an ending the texts never give", () => {
    expect(linkPhoneAccounts([key], [account("a", "Seylan 1111")], "2026-12-28").size).toBe(0);
    expect(linkPhoneAccounts([key], [account("a", "Card 1111", { inactiveFrom: "2026-01-01" })], "2026-12-28").size).toBe(0);
    expect(linkPhoneAccounts([{ ...key, ending: "" }], [account("a", "Card 1111")], "2026-12-28").size).toBe(0);
  });
});

describe("recordedEntries", () => {
  const links = new Map([["NTB|card|1111", card]]);

  it("matches each statement row to one text, nearest day first", () => {
    const entries = [entry({ id: "a", date: "2026-12-02" }), entry({ id: "b", date: "2026-12-04" })];
    const rows = [txn({ id: "late", accountId: "card", amount: 1_000, date: "2026-12-05" })];
    expect([...recordedEntries(entries, links, rows)]).toEqual([["b", "late"]]);
    rows.push(txn({ id: "early", accountId: "card", amount: 1_000, date: "2026-12-02" }));
    expect(new Map(recordedEntries(entries, links, rows))).toEqual(new Map([["a", "early"], ["b", "late"]]));
  });

  it("never matches another account, the other direction, a different amount or a distant day", () => {
    for (const patch of [{ accountId: "dfcc" }, { direction: "credit" as const }, { amount: 1_000.01 }, { date: "2026-12-07" }]) {
      expect(recordedEntries([entry({})], links, [txn({ accountId: "card", amount: 1_000, ...patch })]).size).toBe(0);
    }
  });

  it("matches a foreign purchase by its own amount, or by a close rupee charge", () => {
    const foreign = entry({ cents: 2_000, currency: "USD", settledCents: 630_000 });
    const noted = txn({ accountId: "card", amount: 6_900, note: "FX conversion: USD 20 at 345 = LKR 6,900" });
    expect(recordedEntries([foreign], links, [noted]).size).toBe(1);
    expect(recordedEntries([foreign], links, [txn({ accountId: "card", amount: 6_400 })]).size).toBe(1);
    expect(recordedEntries([foreign], links, [txn({ accountId: "card", amount: 7_000 })]).size).toBe(0);
  });
});

describe("phoneMonth", () => {
  it("counts only money that is really out and not yet recorded", () => {
    const value = report({
      entries: [
        entry({ id: "bought", cents: 100_000, settledCents: 100_000 }),
        entry({ id: "recorded", cents: 200_000, settledCents: 200_000 }),
        entry({ id: "undone", cents: 300_000, settledCents: 300_000 }),
        entry({ id: "undo", direction: "in", kind: "reversal", cents: 300_000, settledCents: 300_000, reversesId: "undone" }),
        entry({ id: "own", kind: "transfer", pairId: "elsewhere" }),
        entry({ id: "sent", kind: "transfer", cents: 5_000_000, settledCents: 5_000_000 }),
        entry({ id: "abroad", currency: "USD", settledCents: null }),
        entry({ id: "older", date: "2026-11-30" }),
      ],
    });
    const month = phoneMonth(value, new Map([["recorded", "row"]]), "2026-12", "LKR");
    expect(month.waiting.map((item) => item.id).sort()).toEqual(["abroad", "bought", "sent"]);
    expect(month).toMatchObject({ spentCents: 100_000, sentCents: 5_000_000, unpriced: 1 });
  });
});

describe("phoneQuestions", () => {
  const options = { fromCents: 400_000, since: "2026-11-01", householdCurrency: "LKR" };
  const links = new Map([["DFCC|account|4444", dfcc]]);
  const ask = (missing: PhoneGap[], rows: Transaction[] = []) =>
    phoneQuestions(report({ missing }), links, new Map(), rows, options).map((item) => item.id);

  it("asks about large unexplained movements, largest first, and keeps the ones not recognised", () => {
    expect(ask([gap({ id: "small", cents: 399_999 }), gap({ id: "mid", cents: 400_000 }), gap({ id: "big", answer: "unknown" })])).toEqual(["big", "mid"]);
  });

  it("stays quiet about anything explained, answered or old", () => {
    expect(ask([
      gap({ answer: "known" }), gap({ otherSideId: "x" }), gap({ noticed: true }), gap({ before: "2026-10-31" }), gap({ currency: "USD" }),
    ])).toEqual([]);
  });

  it("lets one ledger row answer one question", () => {
    const row = txn({ accountId: "dfcc", amount: 250_000, date: "2026-12-07" });
    expect(ask([gap({ id: "first" }), gap({ id: "second" })], [row])).toHaveLength(1);
    expect(ask([gap({ id: "first" })], [{ ...row, direction: "credit" }])).toEqual(["first"]);
  });

  describe("after months without a text", () => {
    const row = (date: string, amount: number, direction: "debit" | "credit" = "debit") => txn({ accountId: "dfcc", amount, date, direction });
    // Out 900,000.42 and in 200,000: one gap of 700,000.42.
    const months = gap({ id: "months", cents: 70_000_042, after: "2026-03-11", before: "2026-11-05" });
    const inside = [row("2026-03-12", 500_000), row("2026-06-01", 300_000.42), row("2026-08-20", 200_000, "credit")];

    it("stays quiet when the statement rows add up to the change, to the cent", () => {
      expect(ask([months], [...inside, row("2026-10-30", 100_000)])).toEqual([]);
    });

    it("still asks when a row is missing, a cent is off, or a row belongs to another account", () => {
      expect(ask([months], inside)).toEqual(["months"]);
      expect(ask([months], [...inside, row("2026-10-30", 100_000.01)])).toEqual(["months"]);
      expect(ask([months], [...inside, { ...row("2026-10-30", 100_000), accountId: "peoples" }])).toEqual(["months"]);
      expect(ask([months], [])).toEqual(["months"]);
    });

    it("works out which of the rows on the first and last days belong to it", () => {
      const edges = [row("2026-03-11", 100_000), row("2026-03-11", 77_000), row("2026-11-05", 55_000, "credit")];
      expect(ask([months], [...inside, ...edges])).toEqual([]);
      expect(ask([months], [...inside, ...edges.slice(1)])).toEqual(["months"]);
    });

    it("does not let a round amount from another day stand in for a missing payment", () => {
      expect(ask([months], [...inside, row("2026-03-10", 100_000), row("2026-11-06", 100_000)])).toEqual(["months"]);
    });

    it("never uses a row a text already announced, or one row for two gaps", () => {
      const rows = [...inside, row("2026-10-30", 100_000)];
      const announced = new Map([["entry", rows[3]!.id]]);
      expect(phoneQuestions(report({ missing: [months] }), links, announced, rows, options)).toHaveLength(1);
      expect(ask([months, { ...months, id: "again" }], rows)).toHaveLength(1);
      expect(ask([{ ...months, approximate: true }], rows)).toEqual(["months"]);
    });
  });
});

describe("neverCharged", () => {
  it("names a purchase the closed statement left out, but not one that may be on the next", () => {
    const covered = { ...card, coverage: statement("2026-12-31") };
    const value = report({ entries: [entry({ id: "gone", date: "2026-12-20" }), entry({ id: "next", date: "2026-12-29" }), entry({ id: "there", date: "2026-12-10" })] });
    const links = new Map([["NTB|card|1111", covered]]);
    expect(neverCharged(value, links, new Map([["there", "row"]]), "2026-12").map((item) => item.id)).toEqual(["gone"]);
    expect(neverCharged(value, new Map([["NTB|card|1111", card]]), new Map(), "2026-12")).toEqual([]);
  });
});

describe("textFills", () => {
  const value = readPhoneReport(shared)!;
  const fills = (list: Account[], transactions: Transaction[] = [], source = value) =>
    textFills(source, linkPhoneAccounts(source.accounts, list, "2026-12-31"), transactions, "2026-12", "2026-12-31", "LKR");

  it("fills only the account whose bank has no readable statement, and adds up to the cent", () => {
    const [fill, ...others] = fills(accounts);
    expect(others).toEqual([]);
    expect(fill).toMatchObject({ account: { id: "peoples" }, throughDate: "2026-12-31", checked: true, unpriced: [] });
    expect(fill!.rows.map((row) => [row.date, row.direction, row.amount])).toEqual([
      ["2026-12-04", "credit", 30_000], ["2026-12-06", "debit", 12_000], ["2026-12-11", "debit", 500], ["2026-12-11", "debit", 50],
    ]);
    // Opening 12,000, closing 29,450: the printed balances and the rows agree exactly.
    const change = fill!.rows.reduce((sum, row) => sum + (row.direction === "credit" ? 1 : -1) * Math.round(row.amount * 100), 0);
    expect(1_200_000 + change).toBe(2_945_000);
  });

  it("adds nothing twice", () => {
    expect(fills(accounts, fills(accounts)[0]!.rows)).toEqual([]);
    expect(fills([{ ...peoples, coverage: statement("2026-12-31") }])).toEqual([]);
    expect(fills([{ ...peoples, coverage: { ...statement("2026-12-31"), source: "manual" } }])).toEqual([]);
    expect(fills([{ ...peoples, coverage: { ...statement("2026-12-06"), source: "manual" } }])[0]!.rows.map((row) => row.date)).toEqual(["2026-12-11", "2026-12-11"]);
  });

  it("leaves out a cancelled purchase and names a foreign one it cannot price", () => {
    const own = { bank: "People's", type: "account" as const, ending: "5555" };
    const source = report({
      accounts: [{ ...own, currency: "LKR", lastTextAt: 1, lastBalanceAt: null, count: 3 }],
      entries: [
        entry({ ...own, id: "undone" }), entry({ ...own, id: "undo", direction: "in", kind: "reversal", reversesId: "undone" }),
        entry({ ...own, id: "abroad", currency: "USD", settledCents: null }),
      ],
    });
    expect(fills([peoples], [], source)).toMatchObject([{ rows: [], checked: false, unpriced: [{ id: "abroad" }] }]);
  });
});

describe("withoutTextTwins", () => {
  it("drops a later statement row once for each row a text already added", () => {
    const text = txn({ id: "text_1", accountId: "peoples", amount: 500, date: "2026-12-11" });
    const rows = [txn({ id: "a", accountId: "peoples", amount: 500, date: "2026-12-12" }), txn({ id: "b", accountId: "peoples", amount: 500, date: "2026-12-12" }), txn({ id: "c", accountId: "card", amount: 500, date: "2026-12-11" })];
    expect(withoutTextTwins([text], rows).map((row) => row.id)).toEqual(["b", "c"]);
    expect(withoutTextTwins([], rows)).toBe(rows);
  });
});
