import { pruneSharedContributions } from "./contributions";
import type { Account, AppData, AssetHolding, MerchantRule, SharedContribution, Transaction } from "./types";

interface Touched<T> {
  id: string;
  /** The fields the action changed, as they were. Undefined means not there; null, that the action created the item. */
  before: Partial<T> | null;
  /** The action deleted the item, so `before` is all of it. */
  deleted?: true;
}

/** What one action touched, so that it alone can be taken back, even after an import, a sync or an unrelated edit. */
export interface LedgerChange {
  transactions: Touched<Transaction>[];
  assetHoldings: Touched<AssetHolding>[];
  accounts: Touched<Account>[];
  sharedContributions?: Touched<SharedContribution>[];
  merchantRules?: Touched<NamedRule>[];
}

type NamedRule = MerchantRule & { id: string };

function changedFields<T extends object>(before: T, after: T): Partial<T> {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof T>;
  return Object.fromEntries([...keys]
    .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
    .map((key) => [key, before[key]])) as Partial<T>;
}

function touched<T extends { id: string }>(before: readonly T[], after: readonly T[]): Touched<T>[] {
  const earlier = new Map(before.map((item) => [item.id, item]));
  const later = new Set(after.map((item) => item.id));
  return [
    ...after.filter((item) => earlier.get(item.id) !== item).map((item) => {
      const known = earlier.get(item.id);
      return { id: item.id, before: known ? changedFields(known, item) : null };
    }),
    ...before.filter((item) => !later.has(item.id)).map((item) => ({ id: item.id, before: item, deleted: true as const })),
  ];
}

function namedRules(rules: AppData["merchantRules"]): NamedRule[] {
  return Object.entries(rules).map(([id, rule]) => ({ ...rule, id }));
}

export function changeBetween(before: AppData, after: AppData): LedgerChange {
  return {
    transactions: touched(before.transactions, after.transactions),
    assetHoldings: touched(before.assetHoldings, after.assetHoldings),
    accounts: touched(before.accounts, after.accounts),
    sharedContributions: touched(before.sharedContributions, after.sharedContributions),
    merchantRules: touched(namedRules(before.merchantRules), namedRules(after.merchantRules))
      .filter(({ before: fields }) => !fields || Object.keys(fields).length > 0),
  };
}

function restore<T extends { id: string }>(items: T[], entries: readonly Touched<T>[] = []): T[] {
  const changes = new Map(entries.map((entry) => [entry.id, entry]));
  const present = new Set(items.map((item) => item.id));
  return [
    ...items.flatMap((item) => {
      const change = changes.get(item.id);
      if (!change) return item;
      if (!change.before) return [];
      const next = { ...item, ...change.before };
      for (const key of Object.keys(change.before) as (keyof T)[]) if (next[key] === undefined) delete next[key];
      return next;
    }),
    ...entries.filter((entry) => entry.deleted && !present.has(entry.id)).map((entry) => entry.before as T),
  ];
}

/** Everything else stays as it is now, and something deleted since stays deleted. */
export function undoLedgerChange(data: AppData, change: LedgerChange): AppData {
  const transactions = restore(data.transactions, change.transactions);
  const accounts = restore(data.accounts, change.accounts);
  return {
    ...data,
    transactions,
    accounts,
    assetHoldings: restore(data.assetHoldings, change.assetHoldings),
    sharedContributions: change.sharedContributions?.length
      ? pruneSharedContributions(restore(data.sharedContributions, change.sharedContributions), transactions, accounts, data.settings.members)
      : data.sharedContributions,
    merchantRules: change.merchantRules?.length
      ? Object.fromEntries(restore(namedRules(data.merchantRules), change.merchantRules).map(({ id, ...rule }) => [id, rule]))
      : data.merchantRules,
  };
}
