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

type Fields = Record<string, unknown>;
interface Item { id: string }

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const isItems = (value: unknown): value is Item[] => Array.isArray(value)
  && value.every((item) => isFields(item) && typeof item.id === "string");

/**
 * What a person changed since they opened something, put on top of how it is now,
 * so saving it does not take back what arrived in between.
 *
 * Reading a stored record can tidy it or skip what this version does not know.
 * With `stored`, `now` is such a record: only what the person was never shown is
 * taken from it, because a tidied value may belong together with another one.
 */
export function onTopOf<T>(mine: T, opened: T, now: T, stored = false): T {
  return merge(mine, opened, now, stored) as T;
}

function merge(mine: unknown, opened: unknown, now: unknown, stored: boolean): unknown {
  if (mine === undefined && opened === undefined) return now;
  // Only a record is put together field by field. Something like "for Alex" is one answer and is taken whole.
  if (isFields(mine) && isFields(opened) && isFields(now) && (stored || typeof mine.id === "string")) {
    const keys = new Set([...Object.keys(mine), ...Object.keys(now)]);
    return Object.fromEntries([...keys]
      .map((key) => [key, merge(mine[key], opened[key], now[key], stored)] as const)
      .filter(([, value]) => value !== undefined));
  }
  if (isItems(mine) && isItems(opened) && isItems(now)) return mergeItems(mine, opened, now, stored);
  return !stored && sameDocument(mine, opened) ? now : mine;
}

function mergeItems(mine: Item[], opened: Item[], now: Item[], stored: boolean): unknown[] {
  const find = (items: Item[], id: string) => items.find((item) => item.id === id);
  return [
    ...mine.flatMap((item) => {
      const [before, current] = [find(opened, item.id), find(now, item.id)];
      if (before && current) return [merge(item, before, current, stored)];
      // Taken away by someone else meanwhile, and not touched here.
      return before && sameDocument(item, before) ? [] : [item];
    }),
    ...now.filter((item) => !find(mine, item.id) && !find(opened, item.id)),
  ];
}
