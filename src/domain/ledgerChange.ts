import type { Account, AppData, AssetHolding, Transaction } from "./types";

interface Touched<T> {
  id: string;
  /** Null when the action created it. */
  before: T | null;
}

/** What one action touched, so that it alone can be taken back, even after a sync or an unrelated edit. */
export interface LedgerChange {
  transactions: Touched<Transaction>[];
  assetHoldings: Touched<AssetHolding>[];
  accounts: Touched<Account>[];
}

function touched<T extends { id: string }>(before: readonly T[], after: readonly T[]): Touched<T>[] {
  const earlier = new Map(before.map((item) => [item.id, item]));
  return after
    .filter((item) => earlier.get(item.id) !== item)
    .map((item) => ({ id: item.id, before: earlier.get(item.id) ?? null }));
}

export function changeBetween(before: AppData, after: AppData): LedgerChange {
  return {
    transactions: touched(before.transactions, after.transactions),
    assetHoldings: touched(before.assetHoldings, after.assetHoldings),
    accounts: touched(before.accounts, after.accounts),
  };
}

function restore<T extends { id: string }>(items: T[], entries: readonly Touched<T>[]): T[] {
  const earlier = new Map(entries.map((entry) => [entry.id, entry.before]));
  return items.flatMap((item) => (earlier.has(item.id) ? earlier.get(item.id) ?? [] : item));
}

/** Everything else stays as it is now, and something deleted since stays deleted. */
export function undoLedgerChange(data: AppData, change: LedgerChange): AppData {
  return {
    ...data,
    transactions: restore(data.transactions, change.transactions),
    assetHoldings: restore(data.assetHoldings, change.assetHoldings),
    accounts: restore(data.accounts, change.accounts),
  };
}
