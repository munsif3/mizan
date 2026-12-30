import { addMonths, daysInMonth, monthOf } from "./dates";
import { ledgerIndexFor, type LedgerIndex } from "./ledgerIndex";
import { isSpendKind } from "./movements";
import type { AssetHolding, FixedCost, Transaction } from "./types";

function normalized(value: string): string {
  return value.replace(/\s+/g, " ").trim().toUpperCase();
}

function validMonth(value: string | undefined): value is string {
  return Boolean(value && /^\d{4}-(0[1-9]|1[0-2])$/.test(value));
}

function monthIndex(from: string, month: string): number {
  const [fromYear, fromMonth] = from.split("-").map(Number);
  const [year, monthNumber] = month.split("-").map(Number);
  return (year! - fromYear!) * 12 + monthNumber! - fromMonth!;
}

export function commitmentActive(commitment: FixedCost, month: string): boolean {
  return (!commitment.from || commitment.from <= month) && (!commitment.until || month <= commitment.until);
}

/**
 * Expected installment for a month. A contractual total caps the schedule, and
 * an explicit final month absorbs small rounding differences.
 */
export function commitmentExpectedAmount(commitment: FixedCost, month: string): number {
  if (!commitmentActive(commitment, month)) return 0;
  const regular = Math.max(0, Number(commitment.amount) || 0);
  const total = Math.max(0, Number(commitment.totalAmount) || 0);
  if (!total || !validMonth(commitment.from)) return regular;
  const index = monthIndex(commitment.from, month);
  if (index < 0) return 0;
  const remaining = Math.max(0, total - regular * index);
  if (!remaining) return 0;
  if (commitment.until === month) return remaining;
  return Math.min(regular, remaining);
}

export function commitmentInvestmentAmount(commitment: FixedCost, month: string): number {
  const due = commitmentExpectedAmount(commitment, month);
  if (commitment.kind === "investment_transfer") return due;
  return Math.min(due, Math.max(0, Number(commitment.investmentAmount) || 0));
}

export function commitmentSpendAmount(commitment: FixedCost, month: string): number {
  const due = commitmentExpectedAmount(commitment, month);
  if (!isSpendKind(commitment.kind)) return 0;
  return Math.max(0, due - commitmentInvestmentAmount(commitment, month));
}

/**
 * How far a changing bill may move from its usual figure. Wide enough for two
 * months paid together, narrow enough that the rent on the same landlord's
 * account is never taken for the electricity.
 */
const VARIES_FROM = 0.25;
const VARIES_TO = 3;

function amountFits(amount: number, commitment: FixedCost, expected: number): boolean {
  if (!expected) return false;
  if (commitment.varies) return amount >= expected * VARIES_FROM && amount <= expected * VARIES_TO;
  return Math.abs(amount - expected) <= Math.max(5, expected * 0.01);
}

/** The amount and statement text both fit, whether or not the commitment had started. */
function looksLikePayment(transaction: Transaction, commitment: FixedCost, expected: number): boolean {
  if (transaction.direction !== "debit" || !amountFits(transaction.amount, commitment, expected)) return false;
  const patterns = commitment.merchantMatch?.map(normalized).filter(Boolean) ?? [];
  if (!patterns.length) return false;
  const description = normalized(transaction.description);
  return patterns.some((pattern) => description.includes(pattern));
}

function transactionMatchesCommitment(transaction: Transaction, commitment: FixedCost): boolean {
  if (transaction.commitmentId === commitment.id) return true;
  return looksLikePayment(transaction, commitment, commitmentExpectedAmount(commitment, monthOf(transaction.date)));
}

function clearCommitmentFields(transaction: Transaction): Transaction {
  const next = { ...transaction };
  delete next.commitmentId;
  delete next.holdingId;
  delete next.investmentAmount;
  return next;
}

function applyCommitment(transaction: Transaction, commitment: FixedCost, holdings: AssetHolding[]): Transaction {
  const holdingId = commitment.holdingId && holdings.some((holding) => holding.id === commitment.holdingId)
    ? commitment.holdingId
    : undefined;
  const investmentAmount = commitment.kind === "investment_transfer"
    ? undefined
    : Math.min(transaction.amount, Math.max(0, Number(commitment.investmentAmount) || 0)) || undefined;
  const spend = isSpendKind(commitment.kind);
  const next: Transaction = {
    ...transaction,
    commitmentId: commitment.id,
    kind: commitment.kind,
    category: spend ? commitment.category : "uncategorized",
    beneficiary: spend ? commitment.beneficiary : { type: "unassigned" },
    ...(holdingId ? { holdingId } : {}),
    ...(investmentAmount ? { investmentAmount } : {}),
  };
  if (!spend) delete next.beneficiarySource;
  if (!holdingId) delete next.holdingId;
  if (!investmentAmount) delete next.investmentAmount;
  delete next.counterpartyId;
  return next;
}

/**
 * Apply explicit commitment merchant matchers after ordinary merchant rules.
 * A one-row correction always wins: it stays the bill's payment, with the
 * purpose and person it was given.
 */
export function applyCommitments(
  transactions: Transaction[],
  commitments: FixedCost[],
  holdings: AssetHolding[],
): Transaction[] {
  return transactions.map((transaction) => {
    // Money in a cash pocket already has its explanation, and so does a row someone corrected.
    if (transaction.pocketAmount || transaction.classificationLocked) return transaction;
    const linked = transaction.commitmentId
      ? commitments.find((commitment) => commitment.id === transaction.commitmentId)
      : undefined;
    if (linked) return applyCommitment(transaction, linked, holdings);
    const candidates = commitments
      .filter((commitment) => transactionMatchesCommitment(transaction, commitment))
      .sort((a, b) => {
        // An exact amount says more than a range: the rent keeps its own payment.
        const steady = Number(Boolean(a.varies)) - Number(Boolean(b.varies));
        if (steady) return steady;
        const aLength = Math.max(0, ...(a.merchantMatch ?? []).map((pattern) => normalized(pattern).length));
        const bLength = Math.max(0, ...(b.merchantMatch ?? []).map((pattern) => normalized(pattern).length));
        return bLength - aLength || a.label.localeCompare(b.label) || a.id.localeCompare(b.id);
      });
    return candidates[0] ? applyCommitment(clearCommitmentFields(transaction), candidates[0], holdings) : transaction;
  });
}

/** Rent for December often leaves the account on 30 November; a standing order on the 25th does not. */
const EARLY_DAYS = 3;

function claimedByAnother(transaction: Transaction, commitment: FixedCost): boolean {
  return Boolean(transaction.commitmentId) && transaction.commitmentId !== commitment.id;
}

/**
 * Payments dated inside a month. A month before the commitment starts is still
 * read, at its first amount, so an early first payment can be recognised.
 */
function paymentsDated(ledgerIndex: LedgerIndex, commitment: FixedCost, month: string): Transaction[] {
  const hasMerchantMatcher = commitment.merchantMatch?.some((pattern) => Boolean(normalized(pattern))) ?? false;
  const candidates = hasMerchantMatcher
    ? ledgerIndex.forMonth(month)
    : ledgerIndex.forCommitment(commitment.id);
  const firstMonth = commitment.from && month < commitment.from ? commitment.from : month;
  const expected = commitmentExpectedAmount(commitment, firstMonth);
  return candidates
    .filter((transaction) => monthOf(transaction.date) === month
      && !claimedByAnother(transaction, commitment)
      && (transaction.commitmentId === commitment.id || looksLikePayment(transaction, commitment, expected)))
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

/**
 * The payment in the last days of a month that belongs to the next one. It only
 * moves when this month already has its own payment, so a bill that simply falls
 * late stays where it is. Changing bills never move: they can have several
 * payments in one month.
 */
function paidAhead(ledgerIndex: LedgerIndex, commitment: FixedCost, month: string): Transaction | undefined {
  if (commitment.varies || (commitment.until && month >= commitment.until)) return undefined;
  const dated = paymentsDated(ledgerIndex, commitment, month);
  const last = dated.at(-1);
  if (!last || daysInMonth(month) - Number(last.date.slice(8, 10)) >= EARLY_DAYS) return undefined;
  const alreadyPaid = dated.length > 1 || paidAhead(ledgerIndex, commitment, addMonths(month, -1));
  return alreadyPaid ? last : undefined;
}

/**
 * The payments that settle a commitment for a month. The ledger keeps every row
 * on its own date; this only decides whether the month still has the bill to come.
 */
export function commitmentMatchedTransactions(
  transactions: readonly Transaction[],
  commitment: FixedCost,
  month: string,
): Transaction[] {
  if (!commitmentActive(commitment, month)) return [];
  const ledgerIndex = ledgerIndexFor(transactions);
  const early = paidAhead(ledgerIndex, commitment, addMonths(month, -1));
  const ahead = paidAhead(ledgerIndex, commitment, month);
  const dated = paymentsDated(ledgerIndex, commitment, month).filter((transaction) => transaction !== ahead);
  return early ? [early, ...dated] : dated;
}

export function commitmentPaidAmount(transactions: readonly Transaction[], commitment: FixedCost): number {
  return transactions
    .filter((transaction) => !claimedByAnother(transaction, commitment)
      && transactionMatchesCommitment(transaction, commitment))
    .reduce((sum, transaction) => sum + Math.max(0, Number(transaction.amount) || 0), 0);
}
