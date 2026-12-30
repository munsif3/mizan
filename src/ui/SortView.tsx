import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, Check, ChevronLeft, ChevronRight } from "lucide-react";
import { categoryInfo } from "../domain/categories";
import { monthLabel, monthOf } from "../domain/dates";
import { matchingKey } from "../domain/rules";
import { needsClassificationReview, netAmount, type ReviewItem } from "../domain/summary";
import type { TransferCandidate } from "../domain/transfers";
import type { Account, CategoryKey, Member, MerchantRule, Split, Transaction } from "../domain/types";
import { Button, IconButton, MoneyValue } from "./bits";
import { ruleFromControls } from "./ruleFields";

type SortBeneficiary = "household" | `member:${string}`;

interface CategoryChoice {
  key: CategoryKey;
  label: string;
  color: string;
}

/** The most recent charges shown before the rest are asked for. */
const SHOWN_CHARGES = 3;

const CATEGORY_CHOICES: CategoryChoice[] = [
  { key: "food", label: "Groceries", color: categoryInfo("food").color },
  { key: "housing", label: "Household", color: categoryInfo("housing").color },
  { key: "dining", label: "Dining out", color: categoryInfo("dining").color },
  { key: "health", label: "Health", color: categoryInfo("health").color },
  { key: "transport", label: "Transport", color: categoryInfo("transport").color },
  { key: "lifestyle", label: "Something else", color: categoryInfo("lifestyle").color },
];

export interface SortViewProps {
  queue: ReviewItem[];
  transferCandidates: TransferCandidate[];
  members: Member[];
  accounts?: Account[];
  allTransactions?: Transaction[];
  money: (value: number) => string;
  financialValuesHidden?: boolean;
  undoLabel: string;
  onCategorizeMerchant: (merchant: string, rule: MerchantRule) => void;
  onCategorizeMerchants: (entries: { merchant: string; rule: MerchantRule }[]) => void;
  onRememberMerchant?: (id: string) => void;
  onSaveSplit: (id: string, split: Split) => void;
  onAdjustSplit: (transaction: Transaction) => void;
  onConfirmTransfer: (debitId: string, creditId: string) => void;
  onRejectTransfer: (debitId: string, creditId: string) => void;
  onUndo: () => void;
}

interface RatioAmounts {
  mine: number;
  other: number;
}

function splitAmounts(amount: number, split: Split): RatioAmounts {
  const totalCents = Math.max(0, Math.round(amount * 100));
  const of = Math.max(1, Math.round(Number(split.of) || 1));
  const mine = Math.min(of, Math.max(0, Math.round(Number(split.mine) || 0)));
  const exactMine = totalCents * (mine / of);
  const exactOther = totalCents - exactMine;
  const mineFloor = Math.floor(exactMine);
  const otherFloor = Math.floor(exactOther);
  const remainder = totalCents - mineFloor - otherFloor;
  if (exactMine >= exactOther) {
    return { mine: (mineFloor + remainder) / 100, other: otherFloor / 100 };
  }
  return { mine: mineFloor / 100, other: (otherFloor + remainder) / 100 };
}

function categoryChoiceFor(key: CategoryKey | undefined): CategoryChoice | undefined {
  return CATEGORY_CHOICES.find((choice) => choice.key === key);
}

function merchantMatch(transaction: Transaction, merchant: string): boolean {
  return matchingKey(transaction.description, [merchant]) === merchant;
}

function dateLabel(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day) return date;
  return `${String(day).padStart(2, "0")} ${new Date(Date.UTC(year, month - 1, day)).toLocaleDateString(undefined, { month: "short", timeZone: "UTC" })}`;
}

function memberKeyLabels(members: Member[]): Map<string, string> {
  const grouped = new Map<string, Member[]>();
  for (const member of members) {
    const initial = member.name.trim().charAt(0).toUpperCase() || "?";
    grouped.set(initial, [...(grouped.get(initial) ?? []), member]);
  }
  return new Map(members.map((member) => {
    const initial = member.name.trim().charAt(0).toUpperCase() || "?";
    const group = grouped.get(initial) ?? [member];
    if (group.length === 1) return [member.id, initial];
    return [member.id, `${initial}${group.indexOf(member) + 1}`];
  }));
}

/** Sort asks what it was and for whom. A loan payment or a gift stays one. */
function ruleFor(item: ReviewItem, category: CategoryKey, beneficiary: SortBeneficiary, solo: boolean): MerchantRule {
  return ruleFromControls(item.suggestedKind ?? "expense", category, beneficiary, item.suggestedCounterpartyId ?? "", solo);
}

/** Which pair is on screen. The key keeps it there when a sync adds or removes others. */
interface PairPlace {
  key: string;
  index: number;
}

function pairKey(pair: TransferCandidate): string {
  return `${pair.debit.id}|${pair.credit.id}`;
}

function TransferReview({
  pair,
  index,
  count,
  answered,
  money,
  financialValuesHidden,
  canUndo,
  onMove,
  onConfirm,
  onReject,
  onUndo,
}: {
  pair: TransferCandidate;
  index: number;
  count: number;
  /** Answered since Sort was opened, so the count climbs to its end instead of shrinking. */
  answered: number;
  money: (value: number) => string;
  financialValuesHidden: boolean;
  canUndo: boolean;
  onMove: (step: 1 | -1) => void;
  onConfirm: () => void;
  onReject: () => void;
  onUndo: () => void;
}) {
  const month = monthLabel(monthOf(pair.debit.date));
  const distance = pair.daysApart === 0 ? "same day" : `${pair.daysApart} day${pair.daysApart === 1 ? "" : "s"} apart`;
  return (
    <article className="sort-card sort-transfer-card">
      {answered + count > 1 && (
        <div className="sort-transfer-nav" role="group" aria-label="Move between questions">
          <span aria-live="polite">{answered + index + 1} of {answered + count}</span>
          {count > 1 && (
            <>
              <IconButton label="Previous question" icon={ChevronLeft} disabled={index === 0} onClick={() => onMove(-1)} />
              <IconButton label="Next question" icon={ChevronRight} disabled={index === count - 1} onClick={() => onMove(1)} />
            </>
          )}
        </div>
      )}
      <h2>{pair.reversal ? "Looks like a charge that was cancelled" : "Looks like your own money moving"}</h2>
      <div className="sort-transfer-legs">
        <div className="sort-transfer-leg">
          <span><strong>{pair.debit.account}</strong><small>{dateLabel(pair.debit.date)} {"\u00B7"} {"\u201C"}{pair.debit.description}{"\u201D"}</small></span>
          <strong className="sort-transfer-debit">{"\u2212"}<MoneyValue formatted={money(netAmount(pair.debit))} hidden={financialValuesHidden} /></strong>
        </div>
        <div className="sort-transfer-arrow"><ArrowDown size={20} aria-hidden="true" /></div>
        <div className="sort-transfer-leg">
          <span><strong>{pair.credit.account}</strong><small>{dateLabel(pair.credit.date)} {"\u00B7"} {"\u201C"}{pair.credit.description}{"\u201D"}</small></span>
          <strong className="sort-transfer-credit">+<MoneyValue formatted={money(netAmount(pair.credit))} hidden={financialValuesHidden} /></strong>
        </div>
      </div>
      <p className="sort-transfer-stake">
        {pair.reversal
          ? <>Same place, same amount, {distance}. If you got it all back it is <strong>not spending</strong></>
          : pair.fee
            ? <><MoneyValue formatted={money(pair.fee)} hidden={financialValuesHidden} /> more went out than came in, usually the bank{"’"}s fee. If you moved it yourself it is <strong>not spending</strong></>
            : <>Same amount, {distance}, both your accounts. If you moved it yourself it is <strong>not spending</strong></>}
        , and counting it would add <MoneyValue formatted={money(netAmount(pair.debit))} hidden={financialValuesHidden} /> to {month}.
      </p>
      <div className="sort-transfer-actions">
        <Button variant="primary" onClick={onConfirm}>{pair.reversal ? "Yes, it was cancelled" : "Yes, one transfer"}</Button>
        <Button variant="secondary" onClick={onReject}>No, two separate things</Button>
        {canUndo && <Button variant="ghost" onClick={onUndo}>Undo last</Button>}
      </div>
      <p className="sort-footnote">You are only asked once about this pair.</p>
    </article>
  );
}

function SplitRatioPreview({
  transaction,
  ratio,
  choice,
  money,
  financialValuesHidden,
  onApply,
  onAdjust,
  onAllGroceries,
}: {
  transaction: Transaction;
  ratio: Split;
  choice: CategoryChoice;
  money: (value: number) => string;
  financialValuesHidden: boolean;
  onApply: () => void;
  onAdjust: () => void;
  onAllGroceries: () => void;
}) {
  const amounts = splitAmounts(transaction.amount, ratio);
  const total = amounts.mine + amounts.other;
  const mineWidth = total > 0 ? (amounts.mine / total) * 100 : 0;
  return (
    <section className="sort-split-card" aria-label="Remembered split ratio">
      <p className="sort-split-intro">You split this shop {ratio.mine}/{ratio.of} before. Do that again?</p>
      <div className="sort-split-rows">
        <div className="sort-split-row">
          <div className="sort-split-row-label"><span className="sort-category-dot" style={{ background: choice.color }} />{choice.label}<strong><MoneyValue formatted={money(amounts.mine)} hidden={financialValuesHidden} /></strong></div>
          <div className="sort-split-bar"><span style={{ width: `${mineWidth}%`, background: choice.color }} /></div>
        </div>
        <div className="sort-split-row">
          <div className="sort-split-row-label"><span className="sort-category-dot" style={{ background: "var(--ql-brand-tint)" }} />Other share<strong><MoneyValue formatted={money(amounts.other)} hidden={financialValuesHidden} /></strong></div>
          <div className="sort-split-bar"><span style={{ width: `${100 - mineWidth}%`, background: "var(--ql-brand-tint)" }} /></div>
        </div>
      </div>
      <div className="sort-split-total"><span>Adds up to</span><strong><MoneyValue formatted={money(total)} hidden={financialValuesHidden} /> {"\u00B7"} exact</strong></div>
      <div className="sort-split-actions">
        <Button variant="primary" onClick={onApply}>Split it that way</Button>
        <div>
          <Button variant="secondary" onClick={onAdjust}>Adjust</Button>
          <Button variant="secondary" onClick={onAllGroceries}>All groceries</Button>
        </div>
      </div>
      <p className="sort-footnote">Only the ratio is remembered. The two shares always add up to the real charge.</p>
    </section>
  );
}

export function SortView({
  queue,
  transferCandidates,
  members,
  allTransactions = [],
  money,
  financialValuesHidden = false,
  undoLabel,
  onCategorizeMerchant,
  onCategorizeMerchants,
  onSaveSplit,
  onAdjustSplit,
  onConfirmTransfer,
  onRejectTransfer,
  onUndo,
}: SortViewProps) {
  const solo = members.length === 1;
  const [skipped, setSkipped] = useState<Set<string>>(() => new Set());
  const [sorted, setSorted] = useState<string[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<CategoryKey | null>(null);
  const [allCharges, setAllCharges] = useState(false);
  const [selectedBeneficiary, setSelectedBeneficiary] = useState<SortBeneficiary>("household");
  const [initialQueueCount, setInitialQueueCount] = useState(queue.length);
  const [pairPlace, setPairPlace] = useState<PairPlace>({ key: "", index: 0 });
  const [answeredPair, setAnsweredPair] = useState<PairPlace | null>(null);
  const [answeredCount, setAnsweredCount] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const memberKeys = useMemo(() => memberKeyLabels(members), [members]);
  // An answered pair leaves the list, so the same position is then the next question.
  const pairCount = transferCandidates.length;
  const keptIndex = transferCandidates.findIndex((candidate) => pairKey(candidate) === pairPlace.key);
  const pairIndex = keptIndex >= 0 ? keptIndex : Math.max(0, Math.min(pairPlace.index, pairCount - 1));
  const pair = transferCandidates[pairIndex];
  const shownPairKey = pair ? pairKey(pair) : "";

  const movePair = (step: 1 | -1) => {
    const index = pairIndex + step;
    const next = transferCandidates[index];
    if (next) setPairPlace({ key: pairKey(next), index });
  };

  const answerPair = (answer: (debitId: string, creditId: string) => void) => {
    if (!pair) return;
    setAnsweredPair({ key: shownPairKey, index: pairIndex });
    setAnsweredCount((count) => count + 1);
    answer(pair.debit.id, pair.credit.id);
    // The next question reuses these buttons, and one left focused looks already chosen.
    heading.current?.focus();
  };

  /** Undoing an answer brings its question back into view, not just back into the list. */
  const undo = () => {
    if (answeredPair) {
      setPairPlace(answeredPair);
      setAnsweredCount((count) => Math.max(0, count - 1));
      heading.current?.focus();
    }
    setAnsweredPair(null);
    onUndo();
  };

  const markSorted = (merchant: string) => {
    setAnsweredPair(null);
    setSorted((items) => items.includes(merchant) ? items : [...items, merchant]);
  };
  const pendingMerchants = useMemo(
    () => queue.filter((item) => !skipped.has(item.merchant)),
    [queue, skipped],
  );
  const current = pendingMerchants[0];
  const currentCharges = useMemo(() => {
    if (!current) return [];
    const matching = allTransactions.filter((transaction) => merchantMatch(transaction, current.merchant));
    const unresolved = matching.filter(needsClassificationReview);
    return (unresolved.length ? unresolved : matching).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  }, [allTransactions, current]);
  const matchingCharges = useMemo(
    () => current ? allTransactions.filter((transaction) => merchantMatch(transaction, current.merchant)) : [],
    [allTransactions, current],
  );
  const rememberedSplit = useMemo(() => {
    if (!current || currentCharges.length === 0) return null;
    const counts = new Map<string, { split: Split; count: number }>();
    const currentChargeIds = new Set(currentCharges.map((transaction) => transaction.id));
    for (const transaction of matchingCharges) {
      if (currentChargeIds.has(transaction.id)) continue;
      if (!transaction.split || transaction.split.of < 2) continue;
      const mine = Math.max(0, Math.round(transaction.split.mine));
      const of = Math.max(2, Math.round(transaction.split.of));
      const key = `${mine}/${of}`;
      const entry = counts.get(key);
      counts.set(key, entry ? { ...entry, count: entry.count + 1 } : { split: { mine, of }, count: 1 });
    }
    const winner = [...counts.values()]
      .filter((entry) => entry.count >= 2)
      .sort((a, b) => b.count - a.count || a.split.of - b.split.of || a.split.mine - b.split.mine)[0];
    return winner?.split ?? null;
  }, [current, currentCharges.length, matchingCharges]);
  // Nothing is chosen for you unless this merchant or one like it has been sorted before.
  const currentChoice = selectedCategory ? categoryChoiceFor(selectedCategory) : undefined;
  const currentCharge = currentCharges[0];
  const completedCount = sorted.length + skipped.size;
  const progressTotal = Math.max(1, initialQueueCount, completedCount);
  const progressPercent = Math.min(100, (completedCount / progressTotal) * 100);
  const remainingCount = pendingMerchants.length;
  const backfillCount = matchingCharges.length || current?.count || 0;

  const resetSelectionFor = (item: ReviewItem | undefined) => {
    const suggested = item?.suggestedCategory && categoryChoiceFor(item.suggestedCategory)
      ? item.suggestedCategory
      : rememberedSplit ? "food" : null;
    setSelectedCategory(suggested);
    setAllCharges(false);
    const suggestedBeneficiary = item?.suggestedBeneficiary;
    if (solo) setSelectedBeneficiary("household");
    else if (suggestedBeneficiary?.type === "member") setSelectedBeneficiary(`member:${suggestedBeneficiary.memberId}`);
    else setSelectedBeneficiary("household");
  };

  useEffect(() => {
    if (shownPairKey) setPairPlace({ key: shownPairKey, index: pairIndex });
  }, [pairIndex, shownPairKey]);

  useEffect(() => {
    if (queue.length > initialQueueCount) setInitialQueueCount(queue.length);
  }, [initialQueueCount, queue.length]);

  useEffect(() => {
    resetSelectionFor(current);
    // The merchant key is the unit of work; resetting only when it changes keeps
    // a category click from wiping the user's current choice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.merchant, solo]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const editing = target instanceof HTMLElement && target.matches("input, select, textarea, [contenteditable='true']");
      const interactive = target instanceof HTMLElement && target.closest("button, input, select, textarea, [contenteditable='true'], [role='dialog']");
      if (editing || interactive) return;
      if (event.metaKey || event.ctrlKey) {
        if (event.key.toLowerCase() === "z") {
          event.preventDefault();
          undo();
        }
        return;
      }
      if (pairCount > 0) {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        movePair(event.key === "ArrowLeft" ? -1 : 1);
        return;
      }
      if (!current) return;
      if (event.key >= "1" && event.key <= "6") {
        event.preventDefault();
        setSelectedCategory(CATEGORY_CHOICES[Number(event.key) - 1]!.key);
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        if (!selectedCategory) return;
        if (rememberedSplit && currentCharge) {
          onSaveSplit(currentCharge.id, rememberedSplit);
          onCategorizeMerchants([{ merchant: current.merchant, rule: ruleFor(current, selectedCategory, selectedBeneficiary, solo) }]);
        } else {
          const rule = ruleFor(current, selectedCategory, selectedBeneficiary, solo);
          onCategorizeMerchant(current.merchant, rule);
        }
        markSorted(current.merchant);
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        setSkipped((items) => new Set(items).add(current.merchant));
        return;
      }
      const key = event.key.toUpperCase();
      const member = members.find((candidate) => (memberKeys.get(candidate.id) ?? "").charAt(0) === key);
      if (member) {
        event.preventDefault();
        setSelectedBeneficiary(`member:${member.id}`);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [answeredPair, current, currentCharge, memberKeys, members, onCategorizeMerchant, onCategorizeMerchants, onSaveSplit, onUndo, pairIndex, rememberedSplit, selectedBeneficiary, selectedCategory, solo, transferCandidates]);

  const commit = (category: CategoryKey | null = selectedCategory, useBatch = false) => {
    if (!current || !category) return;
    const rule = ruleFor(current, category, selectedBeneficiary, solo);
    if (useBatch) onCategorizeMerchants([{ merchant: current.merchant, rule }]);
    else onCategorizeMerchant(current.merchant, rule);
    markSorted(current.merchant);
  };

  const skip = () => {
    if (!current) return;
    setSkipped((items) => new Set(items).add(current.merchant));
  };

  const charges = currentCharges.length || current?.count || 0;
  const shownCharges = allCharges ? currentCharges : currentCharges.slice(-SHOWN_CHARGES);
  const whoFor = solo
    ? members[0]?.name ?? "you"
    : selectedBeneficiary === "household" ? "Both" : members.find((member) => `member:${member.id}` === selectedBeneficiary)?.name ?? "Both";

  const title = pairCount > 1 ? `${pairCount} ${answeredCount ? "left" : "things"} to check`
    : pairCount ? answeredCount ? "Last one to check" : "One thing to check"
      : remainingCount ? `${remainingCount} left to sort` : "All sorted";
  const allChecked = pairCount === 0 && answeredCount > 0 && completedCount === 0
    ? answeredCount > 1 ? `That was the last one. All ${answeredCount} are checked.` : "Checked. That was the only one."
    : "";

  return (
    <div className="sort-view">
      <header className="page-header">
        <h1 ref={heading} tabIndex={-1}>{title}</h1>
        {completedCount > 0 && remainingCount > 0 && (
          <div className="sort-progress" role="img" aria-label={`${completedCount} of ${progressTotal} merchants sorted`}>
            <span style={{ width: `${progressPercent}%` }} />
          </div>
        )}
      </header>

      {allChecked && (
        <p className="sort-checked" role="status">
          <Check size={18} aria-hidden="true" />
          <span>{allChecked}{current ? " Next, the merchants." : ""}</span>
        </p>
      )}

      {pair ? (
        <TransferReview
          pair={pair}
          index={pairIndex}
          count={pairCount}
          answered={answeredCount}
          money={money}
          financialValuesHidden={financialValuesHidden}
          canUndo={Boolean(undoLabel)}
          onMove={movePair}
          onConfirm={() => answerPair(onConfirmTransfer)}
          onReject={() => answerPair(onRejectTransfer)}
          onUndo={undo}
        />
      ) : current ? (
        <article className="sort-card">
          <div className="sort-card-heading">
            <h2>{current.merchant}</h2>
            <strong className="sort-card-total"><MoneyValue formatted={money(current.total)} hidden={financialValuesHidden} currency="small" /></strong>
          </div>
          <div className="sort-charge-list">
            {shownCharges.map((transaction) => (
              <div className="sort-charge-row" key={transaction.id}>
                <span>{dateLabel(transaction.date)} {"\u00B7"} {transaction.account}</span>
                <MoneyValue formatted={money(netAmount(transaction))} hidden={financialValuesHidden} currency="quiet" />
              </div>
            ))}
            {charges > shownCharges.length && (
              <button type="button" className="link-button" onClick={() => setAllCharges(true)}>Show all {charges} charges</button>
            )}
          </div>

          <section className="sort-choice-group">
            <h3>What was it?</h3>
            <div className="sort-choice-list" role="group" aria-label={`Category for ${current.merchant}`}>
              {CATEGORY_CHOICES.map((choice, index) => (
                <button
                  key={choice.key}
                  type="button"
                  className={`sort-choice ${selectedCategory === choice.key ? "selected" : ""}`.trim()}
                  aria-pressed={selectedCategory === choice.key}
                  onClick={() => setSelectedCategory(choice.key)}
                >
                  <span className="sort-category-dot" style={{ background: choice.color }} aria-hidden="true" />{choice.label}
                  <kbd aria-hidden="true">{index + 1}</kbd>
                </button>
              ))}
            </div>
          </section>

          {!solo && (
            <section className="sort-choice-group">
              <h3>Who was it for?</h3>
              <div className="sort-choice-list sort-beneficiary-list" role="group" aria-label={`Who was it for: ${current.merchant}`}>
                <button type="button" className={`sort-choice ${selectedBeneficiary === "household" ? "selected" : ""}`.trim()} aria-pressed={selectedBeneficiary === "household"} onClick={() => setSelectedBeneficiary("household")}>
                  Both of us
                </button>
                {members.map((member) => (
                  <button key={member.id} type="button" className={`sort-choice ${selectedBeneficiary === `member:${member.id}` ? "selected" : ""}`.trim()} aria-pressed={selectedBeneficiary === `member:${member.id}`} onClick={() => setSelectedBeneficiary(`member:${member.id}`)}>
                    {member.name}
                    <kbd aria-hidden="true">{memberKeys.get(member.id) ?? member.name.charAt(0).toUpperCase()}</kbd>
                  </button>
                ))}
              </div>
            </section>
          )}

          {rememberedSplit && currentCharge && currentChoice && (
            <SplitRatioPreview
              transaction={currentCharge}
              ratio={rememberedSplit}
              choice={currentChoice}
              money={money}
              financialValuesHidden={financialValuesHidden}
              onApply={() => {
                onSaveSplit(currentCharge.id, rememberedSplit);
                commit(selectedCategory, true);
              }}
              onAdjust={() => onAdjustSplit(currentCharge)}
              onAllGroceries={() => commit("food")}
            />
          )}

          <p className="sort-rule">
            {currentChoice ? (
              <>
                {current.merchant} will always go to <strong>{currentChoice.label}, {whoFor}</strong>.
                {backfillCount > 1 && ` The ${backfillCount} older ones in your history get corrected too.`}
              </>
            ) : "Mizan remembers your answer, so you are only asked once."}
          </p>

          <div className="sort-card-actions">
            <Button variant="primary" disabled={!selectedCategory} onClick={() => commit()}>Sort it</Button>
            <Button variant="secondary" onClick={skip}>Skip</Button>
            {undoLabel && <Button variant="ghost" onClick={undo}>Undo last</Button>}
          </div>
        </article>
      ) : (
        <section className="ledger-empty-state">
          <h3>{skipped.size ? "You can come back to these later" : "Everything has a default"}</h3>
          <p>{skipped.size ? `${skipped.size} merchant${skipped.size === 1 ? "" : "s"} skipped for now.` : "New merchants will appear here after the next statement import."}</p>
          {undoLabel && <Button variant="ghost" onClick={undo}>Undo last</Button>}
        </section>
      )}
    </div>
  );
}
