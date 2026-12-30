import { accountForTransaction } from "./accounts";
import { addMonths, monthOf } from "./dates";
import { accountActiveOn } from "./memberLifecycle";
import type { Account, Transaction } from "./types";

/** A day or two of shopping says little about a month. */
const FEWEST_DAYS = 7;
/** How far back "usual" looks. */
const USUAL_MONTHS = 3;

type AmountOf = (transaction: Transaction) => number;

/**
 * What everyday spending comes to if the whole month carries on like the part
 * that has been read. A statement stops on its last day, and days nobody has read
 * are not days nothing was spent, so each account goes by its own read days. Those
 * come from `everyday`, all of the month's rows of this kind, so that a part of them
 * is carried forward as fast as the whole.
 */
export function atThisPace(
  rows: readonly Transaction[],
  everyday: readonly Transaction[],
  amountOf: AmountOf,
  accounts: Account[],
  { month, dayNumber, totalDays }: { month: string; dayNumber: number; totalDays: number },
): number {
  const spentOn = new Map<Account | undefined, number>();
  for (const txn of rows) {
    const account = accountForTransaction(txn, accounts);
    spentOn.set(account, (spentOn.get(account) ?? 0) + amountOf(txn));
  }
  const lastDay = new Map<Account | undefined, number>();
  for (const txn of everyday) {
    const account = accountForTransaction(txn, accounts);
    lastDay.set(account, Math.max(lastDay.get(account) ?? 0, Number(txn.date.slice(8, 10))));
  }
  let total = 0;
  for (const [account, spent] of spentOn) {
    const through = account?.coverage?.throughDate ?? "";
    const read = monthOf(through) === month && account?.cadence?.period !== "manual"
      ? Math.max(Number(through.slice(8, 10)), lastDay.get(account) ?? 0, FEWEST_DAYS)
      : dayNumber;
    total += (spent / Math.min(read, dayNumber)) * totalDays;
  }
  return total;
}

/** Accounts people spend from that nobody has read this month, and what they usually come to. */
export interface UnreadSpending {
  accounts: Account[];
  /** Never added to a total. It only says whether a verdict could still turn. */
  usual: number;
}

/** `recorded` is everything this month holds: a bill shows an account was read as well as shopping does. */
export function unreadSpending(
  recorded: readonly Transaction[],
  everydayIn: (month: string) => readonly Transaction[],
  amountOf: AmountOf,
  accounts: Account[],
  month: string,
  today: string,
): UnreadSpending {
  const months = Array.from({ length: USUAL_MONTHS }, (_, index) => everydayIn(addMonths(month, -index - 1)));
  const seen = new Set(recorded.map((txn) => txn.accountId));
  const unread = accounts.flatMap((account) => {
    if (account.cadence?.period === "manual" || !accountActiveOn(account, today)
      || seen.has(account.id) || monthOf(account.coverage?.throughDate) >= month) return [];
    const totals = months.map((rows) => rows.reduce((sum, txn) => sum + (txn.accountId === account.id ? amountOf(txn) : 0), 0));
    // The middle month, so that one large purchase does not count as a habit.
    const usual = totals.sort((left, right) => left - right)[Math.floor(USUAL_MONTHS / 2)]!;
    return usual > 0 ? [{ account, usual }] : [];
  });
  return { accounts: unread.map((item) => item.account), usual: unread.reduce((sum, item) => sum + item.usual, 0) };
}
