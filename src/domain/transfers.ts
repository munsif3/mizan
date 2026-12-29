import { accountForTransaction } from "./accounts";
import { ledgerIndexFor } from "./ledgerIndex";
import { maximumCardinalityMinCostMatch, type MatchEdge } from "./matching";
import { cleanMerchant } from "./rules";
import { netAmount } from "./transactionMath";
import type { Account, Transaction } from "./types";

/** A debit/credit pair that looks like one internal transfer between owned accounts. */
export interface TransferCandidate {
  /** the money-out leg */
  debit: Transaction;
  /** the money-in leg */
  credit: Transaction;
  /** whole days between the two legs (0 = same day) */
  daysApart: number;
  /** What the sending bank added on top, when more went out than came in. */
  fee?: number;
  /** The credit gave this charge back on the same account; no money moved between accounts. */
  reversal?: true;
}

/** Default window: legs of one transfer usually clear within a few days. */
const DEFAULT_WINDOW_DAYS = 5;
const MAX_INDEXED_WINDOW_DAYS = 366;
/** The most a bank adds to a transfer, both flat and as a share of what arrived. */
const MAX_TRANSFER_FEE = 100;
const MAX_TRANSFER_FEE_SHARE = 0.01;
/** How long after a charge the same merchant can still give all of it back. */
const REVERSAL_WINDOW_DAYS = 60;

function dayDiff(a: string, b: string): number {
  const t1 = Date.parse(`${a}T00:00:00Z`);
  const t2 = Date.parse(`${b}T00:00:00Z`);
  if (Number.isNaN(t1) || Number.isNaN(t2)) return Number.POSITIVE_INFINITY;
  return Math.abs(Math.round((t1 - t2) / 86_400_000));
}

/**
 * Exact ISO dates covered by the ordinary finite transfer window. A null
 * result asks the caller to fall back to the full eligible-credit list so
 * unusual dates/window values retain the legacy `dayDiff` semantics.
 */
function indexedDateWindow(date: string, windowDays: number): string[] | null {
  if (!Number.isFinite(windowDays) || windowDays > MAX_INDEXED_WINDOW_DAYS) return null;
  if (windowDays < 0) return [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const timestamp = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) return null;
  const wholeDays = Math.floor(windowDays);
  return Array.from({ length: wholeDays * 2 + 1 }, (_, index) =>
    new Date(timestamp + (index - wholeDays) * 86_400_000).toISOString().slice(0, 10));
}

/** Case-insensitive token set of a description, for a loose "compatible" test. */
function tokens(description: string): Set<string> {
  return new Set(
    description
      .toUpperCase()
      .split(/[^A-Z0-9]+/)
      .filter((word) => word.length >= 3),
  );
}

/** Words banks and card networks print on unrelated rows. */
const PLUMBING_WORDS = new Set([
  "CEFT", "CEFTS", "SLIPS", "FUND", "FUNDS", "TRF", "TRANSFER", "ONLINE", "PAYMENT", "BANK", "COLOMBO", "PVT", "LTD", "LKR",
]);

/** Both descriptions carry the same word, and not just one any bank row could. */
function shareTheirOwnWord(a: string, b: string): boolean {
  const other = tokens(b);
  return [...tokens(a)].some((word) => other.has(word) && !PLUMBING_WORDS.has(word));
}

/**
 * Two legs are "compatible" when either shares a meaningful token with the
 * other, or when neither carries any meaningful token (bare "TRANSFER" rows).
 * Deliberately loose — this only ranks *suggestions*; the user confirms.
 */
function descriptionsCompatible(a: string, b: string): boolean {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 || tb.size === 0) return true;
  for (const word of ta) if (tb.has(word)) return true;
  return false;
}

/** Rows on registered accounts that no answer has paired yet. */
function openLegs(transactions: Transaction[], accounts: Account[], includeConfirmed: boolean) {
  const accountIdOf = (txn: Transaction) => {
    const account = accountForTransaction(txn, accounts);
    return account && account.owner !== "unassigned" ? account.id : undefined;
  };
  const open = (txn: Transaction, kind: Transaction["kind"]) => !txn.linkedTransferId
    && !txn.pocketAmount
    && (txn.kind === kind || (includeConfirmed && txn.kind === "internal_transfer"))
    && Boolean(accountIdOf(txn));
  return {
    accountIdOf,
    debits: transactions.filter((txn) => txn.direction === "debit" && open(txn, "expense")),
    credits: transactions.filter((txn) => txn.direction === "credit" && open(txn, "account_credit")),
  };
}

function rejected(debit: Transaction, credit: Transaction): boolean {
  return Boolean(debit.rejectedTransferIds?.includes(credit.id) || credit.rejectedTransferIds?.includes(debit.id));
}

/** Nearest dates first, then the largest amount. */
function byCloseness(a: TransferCandidate, b: TransferCandidate): number {
  return a.daysApart - b.daysApart || netAmount(b.debit) - netAmount(a.debit) || a.debit.id.localeCompare(b.debit.id);
}

/**
 * Deterministically find debit/credit pairs that look like one internal
 * transfer: the same net amount, dates within `windowDays`, on *different*
 * accounts that are both registered to the household (including a joint
 * account). Description compatibility ranks ambiguous matches but does not
 * block a same-amount pair. An unregistered or unassigned account is never
 * paired.
 *
 * By default, rows already classified as a non-expense movement are skipped.
 * `includeConfirmed` also considers unlinked internal-transfer legs so a later
 * statement import can complete an earlier one-sided classification. Each leg
 * is used at most once. Suggestion only: nothing is reclassified here.
 */
export function detectTransferCandidates(
  transactions: Transaction[],
  accounts: Account[],
  windowDays = DEFAULT_WINDOW_DAYS,
  includeConfirmed = false,
  rankCompatibleDescriptions = true,
): TransferCandidate[] {
  const { debits, credits, accountIdOf } = openLegs(transactions, accounts, includeConfirmed);
  const ledgerIndex = ledgerIndexFor(transactions);
  const eligibleCredits = new Set(credits);
  const creditOrder = new Map(credits.map((credit, index) => [credit, index]));

  const possible: MatchEdge<TransferCandidate>[] = [];
  for (const debit of debits) {
    const dateWindow = indexedDateWindow(debit.date, windowDays);
    const candidateCredits = dateWindow === null
      ? credits
      : dateWindow
        .flatMap((date) => ledgerIndex.forAmountNearOnDate(netAmount(debit), date, 0.005))
        .filter((transaction): transaction is Transaction => eligibleCredits.has(transaction))
        .sort((a, b) => (creditOrder.get(a) ?? 0) - (creditOrder.get(b) ?? 0));
    for (const credit of candidateCredits) {
      if (accountIdOf(credit) === accountIdOf(debit)) continue;
      if (rejected(debit, credit)) continue;
      if (Math.abs(netAmount(credit) - netAmount(debit)) > 0.005) continue;
      const daysApart = dayDiff(debit.date, credit.date);
      if (daysApart > windowDays) continue;
      const descriptionsMatch = descriptionsCompatible(debit.description, credit.description);
      possible.push({
        left: debit.id,
        right: credit.id,
        cost: daysApart * 100 + (rankCompatibleDescriptions && !descriptionsMatch ? 25 : 0),
        value: { debit, credit, daysApart },
      });
    }
  }

  return maximumCardinalityMinCostMatch(possible).sort(byCloseness);
}

/**
 * Transfers where the sending bank put its fee inside the amount that left, so
 * a little more went out than came in. With the amounts no longer proof, both
 * banks must also have printed the same reference.
 */
function detectTransfersWithFee(transactions: Transaction[], accounts: Account[]): TransferCandidate[] {
  const { debits, credits, accountIdOf } = openLegs(transactions, accounts, true);
  const creditsOn = groupBy(credits, (credit) => credit.date);
  const possible: MatchEdge<TransferCandidate>[] = [];
  for (const debit of debits) {
    for (const credit of (indexedDateWindow(debit.date, DEFAULT_WINDOW_DAYS) ?? []).flatMap((date) => creditsOn.get(date) ?? [])) {
      const fee = Math.round((netAmount(debit) - netAmount(credit)) * 100) / 100;
      if (fee <= 0 || fee > MAX_TRANSFER_FEE || fee > netAmount(credit) * MAX_TRANSFER_FEE_SHARE) continue;
      const daysApart = dayDiff(debit.date, credit.date);
      if (accountIdOf(credit) === accountIdOf(debit) || rejected(debit, credit)) continue;
      if (!shareTheirOwnWord(debit.description, credit.description)) continue;
      possible.push({ left: debit.id, right: credit.id, cost: daysApart * 1000 + fee, value: { debit, credit, daysApart, fee } });
    }
  }
  return maximumCardinalityMinCostMatch(possible).sort(byCloseness);
}

/**
 * Charges a merchant gave back in full on the same account: a cancelled order,
 * or a purchase the bank turned into instalments. Without this the charge stays
 * in spending, because the credit is only listed.
 */
function detectReversedCharges(transactions: Transaction[], accounts: Account[]): TransferCandidate[] {
  const { debits, credits, accountIdOf } = openLegs(transactions, accounts, false);
  const sameCharge = (txn: Transaction) =>
    `${accountIdOf(txn)}|${Math.round(netAmount(txn) * 100)}|${cleanMerchant(txn.description)}`;
  const chargesLike = groupBy(debits, sameCharge);
  const possible: MatchEdge<TransferCandidate>[] = [];
  for (const credit of credits) {
    for (const debit of chargesLike.get(sameCharge(credit)) ?? []) {
      const daysApart = dayDiff(debit.date, credit.date);
      if (debit.date > credit.date || daysApart > REVERSAL_WINDOW_DAYS || rejected(debit, credit)) continue;
      possible.push({ left: debit.id, right: credit.id, cost: daysApart, value: { debit, credit, daysApart, reversal: true } });
    }
  }
  return maximumCardinalityMinCostMatch(possible).sort(byCloseness);
}

function groupBy(transactions: Transaction[], keyOf: (txn: Transaction) => string): Map<string, Transaction[]> {
  const groups = new Map<string, Transaction[]>();
  for (const txn of transactions) {
    const key = keyOf(txn);
    const group = groups.get(key);
    if (group) group.push(txn);
    else groups.set(key, [txn]);
  }
  return groups;
}

function without(transactions: Transaction[], pairs: TransferCandidate[]): Transaction[] {
  if (!pairs.length) return transactions;
  const used = new Set(pairs.flatMap((pair) => [pair.debit.id, pair.credit.id]));
  return transactions.filter((txn) => !used.has(txn.id));
}

/**
 * Every pair worth asking the household about, strongest evidence first: the
 * same merchant undoing its own charge, then equal amounts between accounts,
 * then amounts that differ by a bank fee. A row is only ever in one question.
 */
export function detectPairQuestions(transactions: Transaction[], accounts: Account[]): TransferCandidate[] {
  const reversals = detectReversedCharges(transactions, accounts);
  const afterReversals = without(transactions, reversals);
  const transfers = detectTransferCandidates(afterReversals, accounts, undefined, true);
  const withFee = detectTransfersWithFee(without(afterReversals, transfers), accounts);
  return [...transfers, ...withFee, ...reversals];
}

/** Rows whose confirmed partner is on the same account: a charge and the credit that undid it. */
export function reversedChargeIds(transactions: readonly Transaction[]): Set<string> {
  const linked = new Map(transactions.filter((txn) => txn.linkedTransferId).map((txn) => [txn.id, txn]));
  return new Set([...linked.values()]
    .filter((txn) => {
      const partner = linked.get(txn.linkedTransferId!);
      return partner && (partner.accountId ?? partner.account) === (txn.accountId ?? txn.account);
    })
    .map((txn) => txn.id));
}
