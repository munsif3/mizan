import { describe, expect, it } from "vitest";
import { makeImportedTransaction } from "../import/importedTransaction";
import { filterNew } from "./dedupe";
import type { Transaction } from "./types";

function ride(overrides: Partial<Transaction> = {}): Transaction {
  return {
    ...makeImportedTransaction({
      date: "2026-09-15", description: "PICKME RIDE", amount: 850,
      account: "Test Card", direction: "debit",
    }),
    ...overrides,
  };
}

describe("repeat-aware imports", () => {
  it("preserves two identical purchases with distinct document ids", () => {
    const original = ride();
    const imported = filterNew([], [original, ride()]);
    expect(imported).toHaveLength(2);
    expect(imported.map((row) => row.id)).toEqual([original.id, `${original.id}_1`]);
    expect(imported.reduce((sum, row) => sum + row.amount, 0)).toBe(1700);
  });

  it("re-imports the same statement without adding any occurrences", () => {
    const statement = [ride(), ride(), ride({ amount: 1200, id: "other" })];
    const imported = filterNew([], statement);
    expect(filterNew(imported, statement)).toEqual([]);
    expect(filterNew(imported, [...statement].reverse())).toEqual([]);
  });

  it("adds only the excess count from an overlapping statement", () => {
    const original = ride();
    const imported = filterNew([], [original, ride()]);
    const added = filterNew(imported, [ride(), ride(), ride(), ride({ id: "new", date: "2026-09-16" })]);
    expect(added.map((row) => row.id)).toEqual([`${original.id}_2`, "new"]);
    expect(filterNew([...imported, ...added], [ride(), ride(), ride()])).toEqual([]);
  });

  it("recovers a previously dropped repeat without changing stored rows", () => {
    const stored = ride({ note: "Keep my note", category: "transport" });
    const added = filterNew([stored], [ride(), ride()]);
    expect(added).toHaveLength(1);
    expect(added[0]?.id).toBe(`${stored.id}_1`);
    expect(stored.note).toBe("Keep my note");
    expect(stored.category).toBe("transport");
  });

  it("preserves ids for non-repeated rows", () => {
    const statement = [ride(), ride({ id: "next", date: "2026-09-16" })];
    expect(filterNew([], statement)).toEqual(statement);
  });

  it("does not reuse the id of an edited existing row", () => {
    const original = ride();
    const stored = ride({ amount: 500 });
    expect(filterNew([stored], [original])[0]?.id).toBe(`${original.id}_1`);
  });

  it("combines overlapping files using the largest observed occurrence count", () => {
    const first = filterNew([], [ride(), ride()]);
    const combined = [...first, ...filterNew(first, [ride(), ride(), ride()])];
    expect(combined).toHaveLength(3);
    expect(new Set(combined.map((row) => row.id)).size).toBe(3);
    expect(filterNew(combined, [ride(), ride(), ride()])).toEqual([]);
  });

  describe("the same rows from a file with another name", () => {
    const onCard = (overrides: Partial<Transaction> = {}) => ride({ account: "Test Card", accountId: "card", ...overrides });

    it("are known by the account they were put on", () => {
      const stored = filterNew([], [onCard({ rawAccount: "statement" }), onCard({ rawAccount: "statement" })]);
      expect(filterNew(stored, [onCard({ rawAccount: "Test Card" }), onCard({ rawAccount: "Test Card" })])).toEqual([]);
      expect(filterNew(stored, [onCard(), onCard(), onCard()])).toHaveLength(1);
      expect(filterNew(stored, [onCard({ accountId: "other", account: "Other Card" })])).toHaveLength(1);
    });

    it("still keep two cards on one account apart when both are printed", () => {
      const stored = [onCard({ rawAccount: "XXXX 1111" })];
      expect(filterNew(stored, [onCard({ rawAccount: "XXXX 2222" })])).toHaveLength(1);
    });

    it("leave a printed match to the row it belongs to", () => {
      const stored = [onCard({ rawAccount: "XXXX 1111" })];
      const added = filterNew(stored, [onCard({ id: "by-hand", rawAccount: "Test Card" }), onCard({ rawAccount: "XXXX 1111" })]);
      expect(added.map((row) => row.id)).toEqual(["by-hand"]);
    });
  });
});
