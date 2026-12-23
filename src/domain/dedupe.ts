import { cleanMerchant } from "./rules";
import type { Transaction } from "./types";

/** Identity of a transaction for duplicate detection across re-imports. */
export function transactionSignature(txn: Transaction): string {
  return [
    txn.date,
    cleanMerchant(txn.description),
    Number(txn.amount || 0).toFixed(2),
    cleanMerchant(txn.rawAccount || txn.account || "Unknown"),
    txn.direction,
  ].join("|");
}

/**
 * Keep occurrences beyond the count already recorded for each signature.
 * A statement can contain several genuine identical purchases; their ids must
 * also be distinct because each becomes a separate Firestore document.
 */
export function filterNew(existing: Transaction[], incoming: Transaction[]): Transaction[] {
  const remaining = new Map<string, number>();
  for (const txn of existing) {
    const signature = transactionSignature(txn);
    remaining.set(signature, (remaining.get(signature) ?? 0) + 1);
  }
  const usedIds = new Set(existing.map((txn) => txn.id));
  const nextSuffix = new Map<string, number>();
  const fresh: Transaction[] = [];
  for (const txn of incoming) {
    const signature = transactionSignature(txn);
    const recorded = remaining.get(signature) ?? 0;
    if (recorded > 0) {
      remaining.set(signature, recorded - 1);
      continue;
    }
    let id = txn.id;
    let suffix = nextSuffix.get(txn.id) ?? 1;
    while (usedIds.has(id)) id = `${txn.id}_${suffix++}`;
    nextSuffix.set(txn.id, suffix);
    usedIds.add(id);
    fresh.push(id === txn.id ? txn : { ...txn, id });
  }
  return fresh;
}
