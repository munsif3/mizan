import type { DocumentData } from "firebase/firestore";
import type { CloudChange } from "./types";

/**
 * Pure planning for a household save: what really changed, where a new row sits,
 * and which documents another device still needs. Firestore bills every document
 * read and written, so each of these exists to touch only what an edit touched.
 */

export type StoredDocs = Map<string, DocumentData>;

/** Older entries are dropped past these; a device that far behind reloads everything. */
const MAX_CHANGES = 80;
const MAX_CHANGED_DOCS = 600;

/** Same content whatever order the fields arrive in: Firestore does not keep ours. */
export function sameDocument(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length
    && keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && sameDocument(a[key], b[key]));
}

/** Indexes of the longest strictly increasing run of the known positions. */
function longestRising(values: Array<number | undefined>): Set<number> {
  const tails: number[] = [];
  const before = new Array<number>(values.length).fill(-1);
  values.forEach((value, index) => {
    if (value === undefined) return;
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (values[tails[middle]!]! < value) low = middle + 1;
      else high = middle;
    }
    if (low > 0) before[index] = tails[low - 1]!;
    tails[low] = index;
  });
  const kept = new Set<number>();
  for (let index = tails.at(-1) ?? -1; index >= 0; index = before[index]!) kept.add(index);
  return kept;
}

/**
 * Positions for `ids` in their new order. Rows already in the right order keep the
 * position they have and new or moved rows go between them, so adding a January
 * row does not rewrite every row after it.
 */
export function planOrder(ids: string[], stored: (id: string) => unknown): number[] {
  const known = ids.map((id) => {
    const value = stored(id);
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
  });
  const kept = longestRising(known);
  const orders = new Array<number>(ids.length);
  for (let start = 0; start < ids.length;) {
    if (kept.has(start)) {
      orders[start] = known[start]!;
      start += 1;
      continue;
    }
    let end = start;
    while (end < ids.length && !kept.has(end)) end += 1;
    const left = start > 0 ? orders[start - 1] : undefined;
    const right = end < ids.length ? known[end] : undefined;
    for (let index = start; index < end; index += 1) {
      const step = index - start + 1;
      if (left !== undefined && right !== undefined) orders[index] = left + ((right - left) * step) / (end - start + 1);
      else if (right !== undefined) orders[index] = right - (end - index);
      else orders[index] = (left ?? -1) + step;
    }
    start = end;
  }
  // Halving the same gap over and over runs out of precision; start afresh then.
  return orders.every((order, index) => index === 0 || order > orders[index - 1]!) ? orders : ids.map((_, index) => index);
}

/** The change log after one more save, newest last, kept to a bounded size. */
export function appendChange(log: CloudChange[], change: CloudChange): CloudChange[] {
  const kept: CloudChange[] = [];
  let docs = 0;
  for (const entry of [...log, change].reverse()) {
    docs += entry.docs.length;
    if (kept.length >= MAX_CHANGES || docs > MAX_CHANGED_DOCS) break;
    kept.unshift(entry);
  }
  return kept;
}

function isChange(value: unknown): value is CloudChange {
  const raw = value as Partial<CloudChange> | null;
  return typeof raw?.from === "string" && typeof raw.to === "string"
    && Array.isArray(raw.docs) && raw.docs.every((path) => typeof path === "string");
}

/** The change log carried by a manifest, or an empty one if any of it is unreadable. */
export function readChanges(value: unknown): CloudChange[] {
  return Array.isArray(value) && value.every(isChange) ? value : [];
}

/** Every document changed between two versions, or null when the log cannot vouch for all of them. */
export function changesSince(log: CloudChange[], from: string, to: string): string[] | null {
  const start = log.findIndex((change) => change.from === from);
  if (start < 0) return null;
  const docs = new Set<string>();
  let version = from;
  for (const change of log.slice(start)) {
    if (change.from !== version) return null;
    change.docs.forEach((path) => docs.add(path));
    version = change.to;
  }
  return version === to ? [...docs] : null;
}
