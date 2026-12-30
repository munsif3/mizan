import { describe, expect, it } from "vitest";
import { restoredSettlements } from "./settlements";
import type { Settlement } from "./types";

const settlement = (id: string, settledByUid: string, householdId = "home"): Settlement => ({
  id, householdId, month: "2026-06", fromMemberId: "alex", toMemberId: "robin", amount: 5_000,
  settledAt: "2026-07-01T00:00:00.000Z", settledByUid,
});

describe("settlements from a backup", () => {
  it("leaves one the household still holds as it is, and records any other as restored by this person", () => {
    const held = settlement("one", "robin");
    expect(restoredSettlements([{ ...held, amount: 1 }, settlement("two", "robin", "old-home"), settlement("three", "alex")], [held], "home", "alex"))
      .toEqual([held, settlement("two", "alex"), settlement("three", "alex")]);
  });
});
