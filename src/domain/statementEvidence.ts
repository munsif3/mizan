import { confirmAccountCoverage, type CoverageAudit } from "./accountCoverage";
import { accountForTransaction, matchStatementAccount } from "./accounts";
import { addDays } from "./dates";
import { filterNew } from "./dedupe";
import { hasFxConversionEvidence, originalFxAmount } from "./fx";
import { validLifecycleDate } from "./memberLifecycle";
import { normalizeCurrency } from "./money";
import type { Account, Transaction } from "./types";

/** One account inside a statement file, as the bank printed it. Never stored. */
export interface StatementSection {
  /** The same account text the section's transactions carry. */
  account: string;
  /** Stated period, ISO dates. Absent when the format does not print one safely. */
  start?: string;
  end?: string;
  /** Printed ISO currency. Absent when the statement does not say. */
  currency?: string;
}

/** A section plus the account the person explicitly imported it for, if any. */
export interface StatementEvidence extends StatementSection {
  scopedAccountId?: string;
}

export interface ConfirmedPeriod {
  accountId: string;
  label: string;
  start: string;
  end: string;
}

/** Why a stated period needs a person before it can move an account's coverage. */
type CoverageReviewReason = "gap" | "account" | "currency";

export interface CoverageReview extends ConfirmedPeriod {
  reason: CoverageReviewReason;
  /** Coverage in place before this import, "" when there was none. */
  confirmedThrough: string;
}

export interface ResolvedEvidence {
  confirmed: ConfirmedPeriod[];
  review: CoverageReview[];
  /** Accounts whose stated periods add nothing beyond what is already confirmed. */
  alreadyCovered: string[];
}

function usablePeriod(section: StatementSection, today: string): { start: string; end: string } | null {
  const { start, end } = section;
  if (!validLifecycleDate(start) || !validLifecycleDate(end)) return null;
  return start <= end && end <= today ? { start, end } : null;
}

/**
 * Turn stated statement periods into account coverage.
 *
 * A period the bank printed is evidence, so it confirms coverage without asking.
 * It only ever moves coverage forward, and only across days it actually states: a
 * gap after the last confirmed day, an uncertain account match, or a currency
 * that disagrees with the registered account is returned for review instead.
 */
export function resolveStatementEvidence(
  evidence: readonly StatementEvidence[],
  accounts: readonly Account[],
  today: string,
): ResolvedEvidence {
  const byAccount = new Map<string, { account: Account; periods: { start: string; end: string; reason?: CoverageReviewReason }[] }>();
  for (const section of evidence) {
    const period = usablePeriod(section, today);
    if (!period) continue;
    const match = matchStatementAccount(section.account, accounts, period.end).account
      ? matchStatementAccount(section.account, accounts, period.end)
      : matchStatementAccount(section.account, accounts, period.start);
    const scoped = section.scopedAccountId
      ? accounts.find((account) => account.id === section.scopedAccountId)
      : undefined;
    const account = scoped ?? match.account;
    if (!account) continue;
    const reason: CoverageReviewReason | undefined = (scoped ? match.account && match.account.id !== scoped.id : match.ambiguous)
      ? "account"
      : section.currency && account.currency && normalizeCurrency(section.currency) !== normalizeCurrency(account.currency)
        ? "currency"
        : undefined;
    const entry = byAccount.get(account.id) ?? { account, periods: [] };
    entry.periods.push({ ...period, ...(reason ? { reason } : {}) });
    byAccount.set(account.id, entry);
  }

  const resolved: ResolvedEvidence = { confirmed: [], review: [], alreadyCovered: [] };
  for (const { account, periods } of byAccount.values()) {
    const before = account.coverage?.throughDate ?? "";
    const base = { accountId: account.id, label: account.label };
    let through = before;
    let start = "";
    let blocked = null as CoverageReview | null;
    for (const period of [...periods].sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end))) {
      if (through && period.end <= through) continue;
      const gap = Boolean(through) && period.start > addDays(through, 1);
      if (period.reason || gap || blocked) {
        blocked = {
          ...base,
          start: blocked?.start ?? period.start,
          end: blocked && blocked.end > period.end ? blocked.end : period.end,
          reason: blocked?.reason ?? period.reason ?? "gap",
          confirmedThrough: through,
        };
        continue;
      }
      start ||= period.start;
      through = period.end;
    }
    if (through > before) resolved.confirmed.push({ ...base, start, end: through });
    if (blocked) resolved.review.push(blocked);
    if (through === before && !blocked) resolved.alreadyCovered.push(account.id);
  }
  const byLabel = (a: ConfirmedPeriod, b: ConfirmedPeriod) => a.label.localeCompare(b.label);
  resolved.confirmed.sort(byLabel);
  resolved.review.sort(byLabel);
  return resolved;
}

/** Rows from a foreign-currency account whose household value the file never states. */
export interface HeldStatementRows {
  /** Account text as printed, or the account's own name when nothing is printed. */
  account: string;
  currency: string;
  transactions: Transaction[];
}

/**
 * Separate foreign-currency rows that carry no conversion evidence. Their printed
 * amounts are not household money, so they wait for a rate instead of entering the
 * ledger at face value. The currency is the one the statement prints or, when it
 * says nothing, as in a CSV, the one the account is registered in. Rows already
 * recorded, natively or converted earlier, are duplicates rather than new questions.
 */
export function holdUnconvertedRows(
  transactions: readonly Transaction[],
  evidence: readonly StatementEvidence[],
  existing: Transaction[],
  householdCurrency: string,
  accounts: Account[] = [],
): { ready: Transaction[]; held: HeldStatementRows[]; duplicates: number } {
  const household = normalizeCurrency(householdCurrency);
  const printed = new Map(evidence
    .filter((section) => section.currency)
    .map((section) => [section.account, normalizeCurrency(section.currency)]));

  const ready: Transaction[] = [];
  const waiting = new Map<string, { account: string; currency: string; rows: Transaction[] }>();
  for (const transaction of transactions) {
    const account = transaction.rawAccount ?? transaction.account;
    const currency = printed.get(account)
      ?? (household && normalizeCurrency(accountForTransaction(transaction, accounts)?.currency, household));
    if (currency === household || hasFxConversionEvidence(transaction)) {
      ready.push(transaction);
      continue;
    }
    const key = `${account}|${currency}`;
    const group = waiting.get(key) ?? { account, currency, rows: [] };
    group.rows.push(transaction);
    waiting.set(key, group);
  }

  const held: HeldStatementRows[] = [];
  let duplicates = 0;
  for (const { account, currency, rows } of waiting.values()) {
    const convertedEarlier = existing.flatMap((transaction) => {
      const amount = originalFxAmount(transaction, currency);
      return amount === null ? [] : [{ ...transaction, amount }];
    });
    const unseen = filterNew([...existing, ...convertedEarlier], rows);
    duplicates += rows.length - unseen.length;
    if (unseen.length) held.push({ account, currency, transactions: unseen });
  }
  return { ready, held, duplicates };
}

type CoverageFields = Pick<Account, "coverage" | "statementDay" | "statementDaySource">;

/** What one automatic confirmation replaced, so exactly that can be put back. */
export interface CoverageUndoEntry {
  accountId: string;
  label: string;
  before: CoverageFields;
  appliedAt: string;
  through: string;
}

/** Apply confirmed periods to the registry and remember what each one replaced. */
export function applyConfirmedPeriods(
  accounts: Account[],
  confirmed: readonly ConfirmedPeriod[],
  audit: Omit<CoverageAudit, "source">,
): { accounts: Account[]; undo: CoverageUndoEntry[] } {
  const ends = new Map(confirmed.map((period) => [period.accountId, period.end]));
  const undo: CoverageUndoEntry[] = [];
  const next = accounts.map((account) => {
    const end = ends.get(account.id);
    if (!end || end <= (account.coverage?.throughDate ?? "")) return account;
    const { coverage, statementDay, statementDaySource } = account;
    undo.push({
      accountId: account.id,
      label: account.label,
      before: { coverage, statementDay, statementDaySource },
      appliedAt: audit.confirmedAt,
      through: end,
    });
    return confirmAccountCoverage(account, end, { ...audit, source: "statement" });
  });
  return undo.length ? { accounts: next, undo } : { accounts, undo };
}

/**
 * Put back only the coverage fields an automatic confirmation changed. Rows,
 * labels, and other account edits stay. An account whose coverage has moved on
 * since is left alone and reported, because the old value is no longer the truth
 * that change replaced.
 */
export function undoConfirmedPeriods(
  accounts: Account[],
  undo: readonly CoverageUndoEntry[],
): { accounts: Account[]; restored: string[]; superseded: string[] } {
  const entries = new Map(undo.map((entry) => [entry.accountId, entry]));
  const restored: string[] = [];
  const next = accounts.map((account) => {
    const entry = entries.get(account.id);
    if (!entry
      || account.coverage?.confirmedAt !== entry.appliedAt
      || account.coverage.throughDate !== entry.through) return account;
    restored.push(entry.accountId);
    const { coverage: _coverage, ...rest } = account;
    const reverted: Account = { ...rest, ...(entry.before.coverage ? { coverage: entry.before.coverage } : {}) };
    // A closing day typed in after the import is the household's own answer.
    if (account.statementDaySource === "manual") return reverted;
    delete reverted.statementDay;
    delete reverted.statementDaySource;
    return {
      ...reverted,
      ...(entry.before.statementDay ? { statementDay: entry.before.statementDay } : {}),
      ...(entry.before.statementDaySource ? { statementDaySource: entry.before.statementDaySource } : {}),
    };
  });
  return {
    accounts: restored.length ? next : accounts,
    restored: undo.filter((entry) => restored.includes(entry.accountId)).map((entry) => entry.label),
    superseded: undo.filter((entry) => !restored.includes(entry.accountId)).map((entry) => entry.label),
  };
}
