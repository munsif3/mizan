import { monthOf } from "./dates";
import { isSpendKind } from "./movements";
import { netAmount } from "./transactionMath";
import type { AppData, AssetHolding, CategoryKey, SpendBeneficiary, Transaction } from "./types";

/**
 * Cash the household still holds: foreign notes for a trip, or rupees taken out
 * and not spent yet. Changing money is not spending. It becomes spending when
 * someone counts what is left, at the average rate they really paid.
 *
 * A pocket is one cash holding per currency. Its rows are ordinary ledger rows
 * carrying `pocketAmount`, so deleting or undoing a row corrects the pocket too.
 */
export interface CashPocket {
  holding: AssetHolding;
  currency: string;
  /** When the cash being tracked now first went in. An emptied pocket starts afresh. */
  since: string;
  lastDate: string;
  /** In the pocket's own currency. */
  taken: number;
  spent: number;
  returned: number;
  left: number;
  /** Household currency per unit, averaged over what was paid. */
  rate: number;
  /** In the household currency. */
  spentValue: number;
  leftValue: number;
}

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const EMPTY = 0.005;

export const cashPocketId = (currency: string) => `cash_${currency.trim().toUpperCase()}`;

/** What a row put into its pocket, in the household currency. */
function pocketCost(txn: Transaction): number {
  return Math.min(txn.amount, txn.investmentAmount ?? netAmount(txn));
}

/** The pocket as it stood at the end of `through`, or null when nothing ever went in. */
export function cashPocket(data: AppData, holding: AssetHolding, through = "9999-12-31"): CashPocket | null {
  const rows = data.transactions
    .filter((txn) => txn.holdingId === holding.id && txn.pocketAmount && txn.date <= through)
    .sort((left, right) => left.date.localeCompare(right.date) || right.pocketAmount! - left.pocketAmount! || left.id.localeCompare(right.id));
  let pocket: CashPocket | null = null;
  let cost = 0;
  for (const row of rows) {
    const amount = row.pocketAmount!;
    if (amount > 0) {
      if (!pocket || pocket.left < EMPTY) {
        pocket = {
          holding, currency: holding.currency, since: row.date, lastDate: row.date,
          taken: 0, spent: 0, returned: 0, left: 0, rate: 0, spentValue: 0, leftValue: 0,
        };
        cost = 0;
      }
      pocket.taken = round2(pocket.taken + amount);
      pocket.left = round2(pocket.left + amount);
      cost += pocketCost(row);
      pocket.rate = cost / pocket.left;
    } else if (pocket) {
      const out = Math.min(pocket.left, -amount);
      const spending = isSpendKind(row.kind);
      // Taking off what was recorded, not a recalculation, keeps paid = spent + returned + left to the cent.
      cost = Math.max(0, cost - (spending ? row.amount : out * pocket.rate));
      pocket.left = round2(pocket.left - out);
      if (spending) {
        pocket.spent = round2(pocket.spent + out);
        pocket.spentValue = round2(pocket.spentValue + row.amount);
      } else {
        pocket.returned = round2(pocket.returned + out);
      }
    }
    if (pocket) {
      pocket.lastDate = row.date;
      pocket.leftValue = pocket.left < EMPTY ? 0 : round2(cost);
    }
  }
  return pocket;
}

/** Pockets worth showing: something is left, or it was finished within the last month. */
export function openCashPockets(data: AppData, today: string, since: string): CashPocket[] {
  return data.assetHoldings
    .flatMap((holding) => (holding.type === "cash" ? cashPocket(data, holding, today) ?? [] : []))
    .filter((pocket) => pocket.left >= EMPTY || pocket.lastDate >= since)
    .sort((left, right) => right.lastDate.localeCompare(left.lastDate) || left.currency.localeCompare(right.currency));
}

/** How banks here name cash taken out. A shop called "Cash & Carry" is not one. */
const CASH_WORDS = /\bATM\b|\bCASH\s*(?:W|ADV|CHQ|CHEQUE)|\bCWD\b|\bWITHDRAWAL\b/i;

/** Rows that could have paid for an exchange: plain money out that nothing else has claimed. */
function unclaimed(txn: Transaction): boolean {
  return txn.direction === "debit" && (txn.kind === "expense" || txn.kind === "internal_transfer") && !txn.pocketAmount
    && !txn.holdingId && !txn.commitmentId && !txn.linkedTransferId && !txn.split && !txn.investmentAmount;
}

/** Large withdrawals nobody has explained since the start of last month. */
export function cashToAskAbout(rows: readonly Transaction[], since: string, householdCurrency: string): Transaction[] {
  const from = householdCurrency === "LKR" ? 50_000 : 500;
  return rows
    .filter((txn) => unclaimed(txn) && txn.kind === "expense" && txn.source === "imported" && txn.pocketAmount === undefined
      && !txn.classificationLocked && txn.amount >= from && txn.date >= since && CASH_WORDS.test(txn.description))
    .sort((left, right) => right.date.localeCompare(left.date) || right.amount - left.amount);
}

const SOURCE_DAYS = 21;
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** What may have paid `paid` on `date`: withdrawals just before it, and any debit for that same amount. */
export function cashSources(rows: readonly Transaction[], date: string, paid: number): Transaction[] {
  return rows
    .filter((txn) => {
      const days = dayNumber(date) - dayNumber(txn.date);
      return unclaimed(txn) && days >= -3 && days <= SOURCE_DAYS
        && (CASH_WORDS.test(txn.description) || (paid > 0 && Math.abs(txn.amount - paid) <= paid * 0.01));
    })
    .sort((left, right) => Math.abs(left.amount - paid) - Math.abs(right.amount - paid) || right.date.localeCompare(left.date))
    .slice(0, 8);
}

/** The likeliest payer: one row for that amount, otherwise the latest withdrawals that add up to it. */
export function likelySources(sources: readonly Transaction[], paid: number): string[] {
  if (!(paid > 0)) return [];
  const exact = sources.find((txn) => Math.abs(txn.amount - paid) <= paid * 0.01);
  if (exact) return [exact.id];
  const chosen: string[] = [];
  let covered = 0;
  for (const txn of [...sources].sort((left, right) => right.date.localeCompare(left.date))) {
    if (covered >= paid) break;
    chosen.push(txn.id);
    covered += txn.amount;
  }
  return chosen;
}

/** Every cash row is a deliberate answer, so merchant rules must not rewrite it. */
function cashRow(row: Omit<Transaction, "account" | "source" | "classificationLocked">): Transaction {
  return { ...row, account: "Cash", source: "manual", classificationLocked: true };
}

function notSpending(txn: Transaction): Transaction {
  const next: Transaction = { ...txn, kind: "internal_transfer", category: "uncategorized", beneficiary: { type: "unassigned" } };
  delete next.beneficiarySource;
  delete next.counterpartyId;
  delete next.investmentAmount;
  return next;
}

const byDate = (left: Transaction, right: Transaction) => left.date.localeCompare(right.date);
const plain = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 2 });

export interface CashIn {
  id: string;
  date: string;
  currency: string;
  /** In `currency`. */
  received: number;
  /** In the household currency. */
  paid: number;
  /** Ledger rows, or rows from bank texts that are not in the ledger yet, used up in this order. */
  sources: Transaction[];
}

/** Move money into a cash pocket. Whatever the chosen rows do not cover was cash already in hand. */
export function transitionCashIn(data: AppData, input: CashIn): AppData {
  const currency = input.currency.trim().toUpperCase();
  const holdingId = cashPocketId(currency);
  const owner = data.settings.members.length === 1 ? data.settings.members[0]!.id : "joint" as const;
  const existing = data.assetHoldings.find((holding) => holding.id === holdingId);
  const assetHoldings = existing
    ? data.assetHoldings.map((holding) => (holding.id === holdingId ? { ...holding, status: "active" as const } : holding))
    : [...data.assetHoldings, { id: holdingId, label: `${currency} cash`, type: "cash" as const, currency, owner, status: "active" as const, valuations: [] }];

  const note = currency === data.settings.currency ? "Kept as cash"
    : `${currency} ${plain(input.received)} at ${plain(input.paid / input.received)}`;
  let paidLeft = input.paid;
  let receivedLeft = input.received;
  const moved: Transaction[] = [];
  const take = (use: number) => {
    const share = paidLeft - use < EMPTY ? receivedLeft : round2(input.received * use / input.paid);
    paidLeft = round2(paidLeft - use);
    receivedLeft = round2(receivedLeft - share);
    return share;
  };
  for (const source of input.sources) {
    const use = Math.min(source.amount, paidLeft);
    if (use < EMPTY) break;
    const whole = source.amount - use < EMPTY;
    moved.push({
      ...(whole ? notSpending(source) : { ...source, kind: "expense" as const, investmentAmount: round2(use) }),
      holdingId, pocketAmount: take(use), classificationLocked: true, note: [source.note, note].filter(Boolean).join("; "),
    });
  }
  if (paidLeft >= EMPTY) {
    const amount = paidLeft;
    moved.push(cashRow({
      id: input.id, date: input.date, description: `Cash into ${currency}`, amount, category: "uncategorized",
      beneficiary: { type: "unassigned" }, note, direction: "debit", kind: "internal_transfer", holdingId, pocketAmount: take(amount),
    }));
  }
  const changed = new Map(moved.map((txn) => [txn.id, txn]));
  const known = new Set(data.transactions.map((txn) => txn.id));
  return {
    ...data,
    assetHoldings,
    transactions: [
      ...data.transactions.map((txn) => changed.get(txn.id) ?? txn),
      ...moved.filter((txn) => !known.has(txn.id)),
    ].sort(byDate),
  };
}

export interface CashSpending {
  category: CategoryKey;
  beneficiary: SpendBeneficiary;
}

/** Someone counted the cash: whatever is gone since the last count was spent. */
export function transitionCashCounted(
  data: AppData,
  pocket: CashPocket,
  input: CashSpending & { id: string; date: string; left: number },
): AppData {
  const gone = round2(pocket.left - input.left);
  if (gone < EMPTY) return data;
  const foreign = pocket.currency !== data.settings.currency;
  return {
    ...data,
    transactions: [...data.transactions, cashRow({
      id: input.id, date: input.date, description: foreign ? `Cash spent in ${pocket.currency}` : "Cash spent",
      amount: input.left < EMPTY ? pocket.leftValue : round2(gone * pocket.rate), category: input.category, beneficiary: input.beneficiary,
      note: foreign ? `${pocket.currency} ${plain(gone)} at ${plain(pocket.rate)}, the average you paid` : "",
      direction: "debit", kind: "expense", holdingId: pocket.holding.id, pocketAmount: -gone,
    })].sort(byDate),
  };
}

/** What changing `amount` back for `received` costs against the rate that was paid. Negative is a gain. */
export function cashBackLoss(pocket: CashPocket, amount: number, received: number): number {
  return round2(amount * pocket.rate - received);
}

/**
 * Change some of it back. The money returning is not income; only what the
 * exchange lost is spending. A gain is left out rather than called income.
 */
export function transitionCashBack(
  data: AppData,
  pocket: CashPocket,
  input: CashSpending & { ids: [string, string, string]; date: string; amount: number; received: number; keptAsCash: boolean },
): AppData {
  const [backId, lossId, keptId] = input.ids;
  const loss = cashBackLoss(pocket, input.amount, input.received);
  const rows = [cashRow({
    id: backId, date: input.date, description: `${pocket.currency} cash changed back`, amount: input.received, category: "uncategorized",
    beneficiary: { type: "unassigned" }, note: `${pocket.currency} ${plain(input.amount)} at ${plain(input.received / input.amount)}`,
    direction: "credit", kind: "internal_transfer", holdingId: pocket.holding.id, pocketAmount: -input.amount,
  })];
  if (loss >= EMPTY) {
    rows.push(cashRow({
      id: lossId, date: input.date, description: `Lost changing ${pocket.currency} back`, amount: loss, category: input.category,
      beneficiary: input.beneficiary, note: "", direction: "debit", kind: "expense",
    }));
  }
  const next = { ...data, transactions: [...data.transactions, ...rows].sort(byDate) };
  const currency = data.settings.currency;
  return input.keptAsCash
    ? transitionCashIn(next, { id: keptId, date: input.date, currency, received: input.received, paid: input.received, sources: [] })
    : next;
}

/** "I spent it": the withdrawal stays ordinary spending and is not asked about again. */
export function transitionCashWasSpent(data: AppData, row: Transaction): AppData {
  const next = { ...row, pocketAmount: 0 };
  return {
    ...data,
    transactions: data.transactions.some((txn) => txn.id === row.id)
      ? data.transactions.map((txn) => (txn.id === row.id ? next : txn))
      : [...data.transactions, next].sort(byDate),
  };
}

/** The pocket's place in a month-end asset snapshot. */
export function cashPocketValue(data: AppData, holding: AssetHolding, month: string): CashPocket | null {
  const pocket = holding.type === "cash" ? cashPocket(data, holding, `${month}-31`) : null;
  return pocket && (pocket.left >= EMPTY || monthOf(pocket.lastDate) === month) ? pocket : null;
}
