import type { UnreadSpending } from "./pace";
import type { MemberId } from "./types";

/**
 * How a month stands against the promise. `unknown` means the missing answers
 * are large enough to change the verdict, so no verdict is given.
 */
type PromiseVerdict = "none" | "ahead" | "level" | "short" | "unknown";

/** Someone whose pay for the month is not in the figures. */
export interface MissingPay {
  memberId: MemberId;
  name: string;
  /** The currency that has no exchange rate, or "" when no pay is set up at all. */
  currency: string;
  /** Money that did arrive for them, in household currency. Null when it cannot be priced. */
  arrived: number | null;
}

export interface PromiseReading {
  verdict: PromiseVerdict;
  promised: number;
  /** Saved less promised, rounded. */
  difference: number;
  missingPay: MissingPay[];
  /** Counted as spending, but nobody has said what it was. Some of it may only have moved. */
  unsorted: number;
  /** Accounts in use that nothing has been read from in a month still running. */
  unread: string[];
}

/**
 * Judge a month only as far as the evidence goes. Unsorted payments may turn out
 * to be transfers and missing pay adds income, so "short" holds only while the
 * best case is still short. Accounts nobody has read can only have spent more, so
 * "ahead" holds only while their usual spending would leave it ahead.
 */
export function readPromise({ income, saved, targetSaveRate, missingPay, unsorted, unread = { accounts: [], usual: 0 } }: {
  income: number;
  saved: number;
  targetSaveRate: number;
  missingPay: MissingPay[];
  unsorted: number;
  unread?: UnreadSpending;
}): PromiseReading {
  const promised = income * targetSaveRate / 100;
  const difference = Math.round(saved - promised);
  const reading = { promised, difference, missingPay, unsorted, unread: unread.accounts.map((account) => account.label) };
  if (targetSaveRate <= 0) return { ...reading, verdict: "none" };
  if (difference >= 0 && (promised > 0 || !missingPay.length)) {
    if (promised > 0 && difference < unread.usual) return { ...reading, verdict: "unknown" };
    return { ...reading, verdict: promised <= 0 ? "none" : difference ? "ahead" : "level" };
  }
  // A share of any pay that turns up is promised as well.
  const mayArrive = missingPay.reduce((sum, pay) => sum + (pay.arrived ?? Infinity), 0) * (1 - targetSaveRate / 100);
  return { ...reading, verdict: difference + unsorted + mayArrive >= 0 ? "unknown" : "short" };
}
