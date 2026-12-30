import { computeSpendingAttribution, type Transfer } from "./summary";
import type { AppData, Settlement } from "./types";

/** Whether at least this much is still owed, so that settling it cannot turn the debt around. */
export function stillOwed(data: AppData, month: string, { fromId, toId, amount }: Transfer): boolean {
  return computeSpendingAttribution(data, month).transfers.some((transfer) =>
    transfer.fromId === fromId && transfer.toId === toId && transfer.amount >= amount - 0.005);
}

/**
 * Settlements from a backup, as this person may write them into this household. One it still
 * holds stays as it is. The rules let nobody write in another person's name, so any other is
 * recorded by whoever restores it.
 */
export function restoredSettlements(
  backup: readonly Settlement[], current: readonly Settlement[], householdId: string, uid: string,
): Settlement[] {
  const held = new Map(current.map((settlement) => [settlement.id, settlement]));
  return backup.map((settlement) => held.get(settlement.id) ?? { ...settlement, householdId, settledByUid: uid });
}

/** The settlement this person can still take back: their latest in the month, unless they already did. */
export function undoableSettlement(settlements: readonly Settlement[], householdId: string, month: string, uid: string): Settlement | null {
  const latest = settlements
    .filter((settlement) => settlement.householdId === householdId && settlement.month === month && settlement.settledByUid === uid)
    .sort((left, right) => left.settledAt.localeCompare(right.settledAt) || left.id.localeCompare(right.id))
    .at(-1);
  return latest && latest.amount > 0 ? latest : null;
}
