import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SettingsTab, SettingsTarget } from "../../app/settingsTarget";
import { onTopOf } from "../../domain/mergeEdit";
import type { Transaction } from "../../domain/types";

export type RequestConfirmation = (
  title: string,
  body: string,
  confirmLabel: string,
  action: () => void,
) => void;

export function changedTransactions(current: Transaction[], next: Transaction[]): Transaction[] {
  return next.filter((transaction, index) =>
    JSON.stringify(transaction) !== JSON.stringify(current[index]));
}

/**
 * One record being edited while the household can change underneath. What arrives
 * never touches what is being typed, and saving changes only what was typed.
 */
export function useDraft<T extends { id: string }>(items: T[]) {
  const [editing, setEditing] = useState<{ draft: T; opened?: T } | null>(null);
  const draft = editing?.draft ?? null;
  const original = draft ? items.find((item) => item.id === draft.id) : undefined;
  /** The whole list as it would be saved now. */
  const pending = useMemo(() => {
    if (!editing) return items;
    const { draft: mine, opened } = editing;
    if (!items.some((item) => item.id === mine.id)) return [...items, mine];
    return items.map((item) => item.id === mine.id && opened ? onTopOf(mine, opened, item) : item);
  }, [editing, items]);
  const open = useCallback((item: T) => {
    setEditing({ draft: item, opened: items.find(({ id }) => id === item.id) });
  }, [items]);
  const patch = useCallback((change: Partial<T> | ((current: T) => Partial<T>)) => setEditing((current) => current && {
    ...current,
    draft: { ...current.draft, ...(typeof change === "function" ? change(current.draft) : change) },
  }), []);
  const close = useCallback(() => setEditing(null), []);
  // A confirmation can stay open while something arrives, so what it does is worked out when it is given.
  const newest = useRef({ items, pending });
  useEffect(() => { newest.current = { items, pending }; }, [items, pending]);
  const saved = useCallback(() => newest.current.pending, []);
  const without = useCallback((id: string) => newest.current.items.filter((item) => item.id !== id), []);
  return { draft, original, pending, saved, without, open, patch, close };
}

/** Open what a link into Settings pointed at, once: a later sync is no reason to open it again. */
export function useLinkedItem(target: SettingsTarget, tab: SettingsTab, open: (itemId: string) => boolean): void {
  const opened = useRef<SettingsTarget | null>(null);
  useEffect(() => {
    if (target.tab !== tab || !target.itemId || opened.current === target) return;
    if (open(target.itemId)) opened.current = target;
  }, [open, tab, target]);
}
