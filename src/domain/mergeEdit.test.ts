import { describe, expect, it } from "vitest";
import { onTopOf } from "./mergeEdit";

const opened = {
  id: "visa", label: "Visa", match: ["VISA 1"], owner: { type: "member", memberId: "alex" },
  sources: [{ id: "one", amount: 1 }, { id: "two", amount: 2 }],
} as Record<string, unknown> & { id: string };

describe("putting an edit on top of what arrived meanwhile", () => {
  it("changes only what was typed", () => {
    const now = { ...opened, label: "Visa Gold", coverage: { throughDate: "2026-12-28" } };
    expect(onTopOf({ ...opened, match: ["VISA 1", "VISA 2"] }, opened, now)).toEqual({ ...now, match: ["VISA 1", "VISA 2"] });
  });

  it("removes what was cleared, and lets the typed value win where both changed it", () => {
    const { label: _label, ...cleared } = opened;
    expect(onTopOf<object>(cleared, opened, { ...opened, match: [] })).toEqual({ ...cleared, match: [] });
    expect(onTopOf({ ...opened, label: "Mine" }, opened, { ...opened, label: "Theirs" })).toMatchObject({ label: "Mine" });
  });

  it("never mixes two versions of one answer", () => {
    const mine = { ...opened, owner: { type: "member", memberId: "robin" } };
    expect(onTopOf<object>(mine, opened, { ...opened, owner: { type: "household" } })).toEqual(mine);
  });

  it("puts lists together one by one", () => {
    const mine = { ...opened, sources: [{ id: "one", amount: 10 }, { id: "two", amount: 2 }, { id: "new", amount: 5 }] };
    const now = { ...opened, sources: [{ id: "one", amount: 1, label: "Pay" }, { id: "theirs", amount: 7 }] };
    // They removed "two", which nobody touched here.
    expect(onTopOf(mine, opened, now).sources).toEqual([{ id: "one", amount: 10, label: "Pay" }, { id: "new", amount: 5 }, { id: "theirs", amount: 7 }]);
  });

  it("takes from a stored record only what was never shown", () => {
    const shown = { id: "t", amount: 3000, note: "FX conversion", kind: "expense" };
    const stored = { id: "t", amount: 10, note: "", kind: "later-kind", receipt: "r1", source: { page: 2 } };
    expect(onTopOf<object>({ ...shown, note: "FX conversion; lunch" }, shown, stored, true))
      .toEqual({ id: "t", amount: 3000, note: "FX conversion; lunch", kind: "expense", receipt: "r1", source: { page: 2 } });
  });
});
