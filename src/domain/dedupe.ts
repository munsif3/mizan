import { cleanMerchant } from "./rules";
import type { Transaction } from "./types";

/** The same movement, whichever account it is on. */
function movement(txn: Transaction): string {
  return [
    txn.date,
    cleanMerchant(txn.description),
    Number(txn.amount || 0).toFixed(2),
    txn.direction,
  ].join("|");
}

function printedAccount(txn: Transaction): string {
  return cleanMerchant(txn.rawAccount || txn.account || "Unknown");
}

/**
 * A row put on a registered account by hand carries the account's own name where
 * a statement would print a number. Its file may have had any name last time, so
 * the account it is on is what identifies it.
 */
function namedByHand(txn: Transaction): boolean {
  return Boolean(txn.accountId) && printedAccount(txn) === cleanMerchant(txn.account);
}

function sameAccount(left: Transaction, right: Transaction): boolean {
  return left.accountId === right.accountId && (namedByHand(left) || namedByHand(right));
}

/** Positions of the incoming rows that are already recorded, each answered by a recorded row of its own. */
function alreadyRecorded(existing: readonly Transaction[], incoming: readonly Transaction[]): Set<number> {
  const free = new Map<string, Transaction[]>();
  for (const txn of existing) {
    const key = movement(txn);
    const rows = free.get(key);
    if (rows) rows.push(txn);
    else free.set(key, [txn]);
  }
  const known = new Set<number>();
  // The printed account decides first, so a looser match never takes the row a surer one needs.
  for (const matches of [(a: Transaction, b: Transaction) => printedAccount(a) === printedAccount(b), sameAccount]) {
    incoming.forEach((txn, position) => {
      const rows = known.has(position) ? undefined : free.get(movement(txn));
      const index = rows?.findIndex((row) => matches(row, txn)) ?? -1;
      if (index < 0) return;
      rows!.splice(index, 1);
      known.add(position);
    });
  }
  return known;
}

/**
 * Keep occurrences beyond the count already recorded for each movement.
 * A statement can contain several genuine identical purchases; their ids must
 * also be distinct because each becomes a separate Firestore document.
 */
export function filterNew(existing: Transaction[], incoming: Transaction[]): Transaction[] {
  const known = alreadyRecorded(existing, incoming);
  const usedIds = new Set(existing.map((txn) => txn.id));
  const nextSuffix = new Map<string, number>();
  const fresh: Transaction[] = [];
  for (const [position, txn] of incoming.entries()) {
    if (known.has(position)) continue;
    let id = txn.id;
    let suffix = nextSuffix.get(txn.id) ?? 1;
    while (usedIds.has(id)) id = `${txn.id}_${suffix++}`;
    nextSuffix.set(txn.id, suffix);
    usedIds.add(id);
    fresh.push(id === txn.id ? txn : { ...txn, id });
  }
  return fresh;
}
