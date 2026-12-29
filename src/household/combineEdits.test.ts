import { describe, expect, it } from "vitest";
import type { AppData, Transaction } from "../domain/types";
import { emptyData } from "../storage/schema";
import { combineEdits } from "./combineEdits";
import { appDataFromDocs, householdDocs, type ConfirmedHousehold } from "./householdDocs";
import { appDataToCloudCollections } from "./households";

function row(id: string, patch: Partial<Transaction> = {}): Transaction {
  return {
    id, date: "2026-03-10", description: `ROW ${id}`, amount: 100, category: "uncategorized", beneficiary: { type: "unassigned" },
    account: "TEST 0001", note: "", source: "imported", direction: "debit", kind: "expense", ...patch,
  };
}

function household(rows: Transaction[], patch: Partial<AppData> = {}): AppData {
  const data = { ...emptyData(), ...patch };
  return { ...data, transactions: rows, settings: { ...data.settings, currency: "LKR" } };
}

/** The same data as Firestore would hold it, continuing from an earlier copy when there is one. */
function stored(data: AppData, from?: ConfirmedHousehold): ConfirmedHousehold {
  const cloud = appDataToCloudCollections(data, "someone", "2026-12-29T00:00:00.000Z");
  return { revision: "r1", version: "v", settings: cloud.settings!, docs: householdDocs(cloud, from?.docs), changes: [] };
}

/** Both sides start from the same household, change it separately, and are then put together. */
function together(start: AppData, mine: (data: AppData) => AppData, theirs: (data: AppData) => AppData) {
  const before = stored(start);
  const basis = appDataFromDocs(before.settings, before.docs);
  return combineEdits(mine(basis), basis, before, stored(theirs(basis), before));
}

const change = (id: string, patch: Partial<Transaction>) => (data: AppData): AppData => ({
  ...data, transactions: data.transactions.map((item) => (item.id === id ? { ...item, ...patch } : item)),
});
const remove = (id: string) => (data: AppData): AppData => ({ ...data, transactions: data.transactions.filter((item) => item.id !== id) });
const add = (item: Transaction) => (data: AppData): AppData => ({ ...data, transactions: [...data.transactions, item] });
const find = (data: AppData, id: string) => data.transactions.find((item) => item.id === id);

describe("putting two people's edits together", () => {
  const start = household([row("a"), row("b"), row("c")]);

  it("keeps both when they touched different payments", () => {
    const { ours, theirs, clashes } = together(start, change("a", { category: "food" }), change("b", { category: "transport" }));
    expect(clashes).toEqual([]);
    expect(theirs).toBe(ours);
    expect(ours.transactions.map((item) => item.category)).toEqual(["food", "transport", "uncategorized"]);
  });

  it("asks only about the payment both changed, and keeps everything else either way", () => {
    const { ours, theirs, clashes } = together(
      start,
      (data) => add(row("mine"))(change("a", { category: "food" })(data)),
      (data) => add(row("other"))(change("a", { category: "dining" })(data)),
    );
    expect(clashes).toEqual([{ collection: "transactions", id: "a" }]);
    expect([find(ours, "a")?.category, find(theirs, "a")?.category]).toEqual(["food", "dining"]);
    for (const data of [ours, theirs]) expect(data.transactions.map((item) => item.id).sort()).toEqual(["a", "b", "c", "mine", "other"]);
  });

  it("does not ask when both made the same change", () => {
    const { ours, clashes } = together(start, change("a", { category: "food" }), change("a", { category: "food" }));
    expect(clashes).toEqual([]);
    expect(find(ours, "a")?.category).toBe("food");
  });

  it("asks when one deleted a payment the other changed, and lets a plain delete through", () => {
    const { ours, theirs, clashes } = together(start, (data) => remove("b")(remove("a")(data)), change("a", { note: "keep this" }));
    expect(clashes).toEqual([{ collection: "transactions", id: "a" }]);
    expect(ours.transactions.map((item) => item.id)).toEqual(["c"]);
    expect(theirs.transactions.map((item) => item.id)).toEqual(["a", "c"]);
  });

  it("counts a statement once when both imported it", () => {
    const statement = [row("txn_1"), row("txn_2")];
    const both = (data: AppData) => statement.reduce((next, item) => add(item)(next), data);
    const { ours, clashes } = together(start, both, both);
    expect(clashes).toEqual([]);
    expect(ours.transactions).toHaveLength(5);
  });

  it("combines settings field by field, and rates currency by currency", () => {
    const setting = (patch: Partial<AppData["settings"]>) => (data: AppData): AppData => ({ ...data, settings: { ...data.settings, ...patch } });
    const { ours, theirs, clashes } = together(
      start,
      setting({ targetSaveRate: 30, fxRates: { USD: 329, EUR: 350 } }),
      setting({ showSettlementOnBalance: false, fxRates: { USD: 315, SGD: 240 } }),
    );
    expect(clashes).toEqual([{ collection: "settings", id: "USD rate" }]);
    expect(ours.settings).toMatchObject({ targetSaveRate: 30, showSettlementOnBalance: false, fxRates: { USD: 329, EUR: 350, SGD: 240 } });
    expect(theirs.settings.fxRates).toEqual({ USD: 315, EUR: 350, SGD: 240 });
  });

  it("combines merchant answers, whoever wrote them last", () => {
    const rule = (key: string, category: "food" | "dining") => (data: AppData): AppData =>
      ({ ...data, merchantRules: { ...data.merchantRules, [key]: { category, beneficiary: { type: "household" }, kind: "expense" } } });
    const { ours, clashes } = together(start, rule("SHOP ONE", "food"), rule("SHOP TWO", "dining"));
    expect(clashes).toEqual([]);
    expect(Object.keys(ours.merchantRules).sort()).toEqual(["SHOP ONE", "SHOP TWO"]);
  });

  it("does not mistake a moved row for a changed one", () => {
    const reversed = (data: AppData): AppData => ({ ...data, transactions: [...data.transactions].reverse() });
    const { ours, clashes } = together(start, change("a", { category: "food" }), reversed);
    expect(clashes).toEqual([]);
    expect(find(ours, "a")?.category).toBe("food");
  });

  it("does not mistake tidying an old record while reading it for an edit", () => {
    const before = stored(start);
    const { showSettlementOnBalance: _absent, ...oldSettings } = before.settings;
    const old = { ...before, settings: oldSettings };
    before.docs.transactions.set("a", { ...before.docs.transactions.get("a")!, amount: "100" });
    const basis = appDataFromDocs(old.settings, before.docs);
    const latest = stored(change("a", { category: "food" })(basis), old);
    const { ours, clashes } = combineEdits(change("b", { category: "dining" })(basis), basis, old, latest);
    expect(clashes).toEqual([]);
    expect([find(ours, "a")?.category, find(ours, "b")?.category]).toEqual(["food", "dining"]);
  });

  it("keeps the two halves of a transfer together when one half clashes", () => {
    const link = (from: string, to: string) => (data: AppData) =>
      change(from, { kind: "internal_transfer", linkedTransferId: to })(change(to, { kind: "internal_transfer", linkedTransferId: from })(data));
    const { ours, theirs, clashes } = together(start, link("a", "b"), link("b", "c"));
    expect(clashes.map((clash) => clash.id).sort()).toEqual(["a", "b", "c"]);
    for (const data of [ours, theirs]) {
      for (const item of data.transactions.filter((txn) => txn.linkedTransferId)) {
        expect(find(data, item.linkedTransferId!)?.linkedTransferId).toBe(item.id);
      }
    }
    expect(find(ours, "c")?.linkedTransferId).toBeUndefined();
    expect(find(theirs, "a")?.linkedTransferId).toBeUndefined();
  });

  it("never loses or invents an edit, whatever both people did", () => {
    let seed = 20261229;
    const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
    const categories = ["food", "dining", "transport"] as const;
    for (let round = 0; round < 150; round += 1) {
      const ids = Array.from({ length: 24 }, (_, index) => `t${index}`);
      const edits = (side: string) => {
        const made = new Map<string, Transaction | null>();
        for (const id of ids) {
          const roll = random();
          if (roll < 0.25) made.set(id, row(id, { category: categories[Math.floor(random() * 3)]! }));
          else if (roll < 0.35) made.set(id, null);
        }
        if (random() < 0.5) made.set(`${side}${round}`, row(`${side}${round}`));
        if (random() < 0.3) made.set("shared", row("shared", { note: random() < 0.5 ? "x" : "y" }));
        return made;
      };
      const apply = (made: Map<string, Transaction | null>) => (data: AppData): AppData => ({
        ...data,
        transactions: [
          ...data.transactions.flatMap((item) => (made.has(item.id) ? made.get(item.id) ?? [] : item)),
          ...[...made].flatMap(([id, item]) => (item && !ids.includes(id) ? item : [])),
        ],
      });
      const [mine, other] = [edits("m"), edits("o")];
      const { ours, theirs, clashes } = together(household(ids.map((id) => row(id))), apply(mine), apply(other));

      const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
      const clashing = new Set(clashes.map((clash) => clash.id));
      for (const id of new Set([...ids, ...mine.keys(), ...other.keys()])) {
        const before = ids.includes(id) ? row(id) : null;
        const [my, their] = [mine.has(id) ? mine.get(id)! : before, other.has(id) ? other.get(id)! : before];
        const shouldAsk = !same(my, before) && !same(their, before) && !same(my, their);
        expect(clashing.has(id), `round ${round}, ${id}`).toBe(shouldAsk);
        const agreed = same(my, before) ? their : my;
        expect(find(ours, id)?.category, `round ${round}, ${id}`).toBe(agreed?.category);
        expect(find(theirs, id)?.category, `round ${round}, ${id}`).toBe((shouldAsk ? their : agreed)?.category);
        expect(Boolean(find(ours, id))).toBe(Boolean(agreed));
      }
    }
  });
});
