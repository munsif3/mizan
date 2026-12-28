import { useId, useMemo, useState } from "react";
import { cashBackLoss, cashSources, likelySources, type CashIn, type CashPocket, type CashSpending } from "../domain/cashPockets";
import { spendingCategoryOptions } from "../domain/categories";
import { dayLabel, isoDateOf } from "../domain/dates";
import type { CategoryKey, CustomCategory, Member, SpendBeneficiary, Transaction } from "../domain/types";
import type { CashTask } from "./CashCard";
import { COMMON_CURRENCIES } from "./currencies";
import { Button, Modal } from "./bits";

export interface CashModalProps {
  task: CashTask;
  /** Ledger rows and bank-text rows that might have paid for it. */
  rows: Transaction[];
  members: Member[];
  customCategories: CustomCategory[];
  householdCurrency: string;
  money: (value: number) => string;
  currencyMoney: (value: number, currency: string) => string;
  today?: Date;
  onCashIn: (input: Omit<CashIn, "id">) => void;
  onCounted: (pocket: CashPocket, input: CashSpending & { date: string; left: number }) => void;
  onCashBack: (pocket: CashPocket, input: CashSpending & { date: string; amount: number; received: number; keptAsCash: boolean }) => void;
  onClose: () => void;
}

/** One short form per thing that can happen to cash: change it, count it, change it back. */
export function CashModal(props: CashModalProps) {
  return props.task.task === "in" ? <ChangeForm {...props} source={props.task.source} /> : <PocketForm {...props} task={props.task} />;
}

function numberField(label: string, value: string, onChange: (value: string) => void) {
  return (
    <label className="field">
      <span>{label}</span>
      <input aria-label={label} type="number" min="0" step="0.01" inputMode="decimal" required value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function ChangeForm({ source, rows, householdCurrency, money, today = new Date(), onCashIn, onClose }: CashModalProps & { source?: Transaction }) {
  const listId = useId();
  const [currency, setCurrency] = useState("");
  const [received, setReceived] = useState("");
  const [paid, setPaid] = useState(source ? String(source.amount) : "");
  const [date, setDate] = useState(source?.date ?? isoDateOf(today));
  const [picked, setPicked] = useState<string[] | null>(source ? [source.id] : null);
  const [error, setError] = useState("");
  const paidAmount = Number(paid) || 0;
  const receivedAmount = Number(received) || 0;
  const code = currency.trim().toUpperCase();

  const sources = useMemo(() => {
    const found = cashSources(rows, date, paidAmount);
    return source && !found.some((row) => row.id === source.id) ? [source, ...found] : found;
  }, [rows, date, paidAmount, source]);
  const chosenIds = picked ?? likelySources(sources, paidAmount);
  const chosen = sources.filter((row) => chosenIds.includes(row.id));
  const covered = chosen.reduce((sum, row) => sum + row.amount, 0);

  function submit() {
    if (!/^[A-Z]{3}$/.test(code)) return setError("Enter the currency as three letters, such as SGD.");
    if (code === householdCurrency) return setError(`Choose the currency you got, not ${householdCurrency}.`);
    if (receivedAmount <= 0 || paidAmount <= 0) return setError("Enter both amounts.");
    if (!date) return setError("Choose the date.");
    onCashIn({ date, currency: code, received: receivedAmount, paid: paidAmount, sources: chosen });
    onClose();
  }

  return (
    <Modal title="Changed to foreign cash" onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <div className="form-grid">
          <label className="field">
            <span>Currency you got</span>
            <input aria-label="Currency you got" list={listId} maxLength={3} autoCapitalize="characters" autoComplete="off" required value={currency} onChange={(event) => setCurrency(event.target.value.toUpperCase())} />
            <datalist id={listId}>{COMMON_CURRENCIES.filter((item) => item !== householdCurrency).map((item) => <option key={item} value={item} />)}</datalist>
          </label>
          {numberField(`How much ${/^[A-Z]{3}$/.test(code) ? code : "foreign cash"}`, received, setReceived)}
        </div>
        <div className="form-grid">
          {numberField(`${householdCurrency} you paid`, paid, setPaid)}
          <label className="field"><span>Date</span><input aria-label="Date" type="date" required max={isoDateOf(today)} value={date} onChange={(event) => setDate(event.target.value)} /></label>
        </div>
        {receivedAmount > 0 && paidAmount > 0 && code && <p className="muted">That is {(paidAmount / receivedAmount).toFixed(2)} {householdCurrency} for each {code}.</p>}
        {paidAmount > 0 && sources.length > 0 && (
          <fieldset className="cash-sources">
            <legend>Which money paid for it?</legend>
            {sources.map((row) => (
              <label key={row.id}>
                <input
                  type="checkbox"
                  checked={chosenIds.includes(row.id)}
                  onChange={() => setPicked(chosenIds.includes(row.id) ? chosenIds.filter((id) => id !== row.id) : [...chosenIds, row.id])}
                />
                <span>{money(row.amount)} · {dayLabel(row.date)}<small>{row.description}</small></span>
              </label>
            ))}
          </fieldset>
        )}
        {paidAmount > 0 && (
          <p className="muted">
            {covered < paidAmount
              ? `${money(paidAmount - covered)} is taken as cash you already had.`
              : covered > paidAmount ? `The other ${money(covered - paidAmount)} stays as spending.` : "None of it counts as spending yet."}
          </p>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit">Save</Button>
        </div>
      </form>
    </Modal>
  );
}

function PocketForm({ task, members, customCategories, householdCurrency, money, currencyMoney, today = new Date(), onCounted, onCashBack, onClose }: CashModalProps & {
  task: Extract<CashTask, { task: "count" | "back" }>;
}) {
  const { pocket } = task;
  const counting = task.task === "count";
  const choices = spendingCategoryOptions(customCategories);
  const [amount, setAmount] = useState("");
  const [received, setReceived] = useState("");
  const [kept, setKept] = useState(false);
  const [date, setDate] = useState(isoDateOf(today));
  const [category, setCategory] = useState<CategoryKey>(
    () => choices.find((choice) => /travel|trip|holiday|vacation/i.test(choice.label))?.key ?? "lifestyle",
  );
  const [who, setWho] = useState(members.length === 1 ? members[0]!.id : "household");
  const [error, setError] = useState("");

  const value = Number(amount);
  const typed = amount.trim() !== "" && Number.isFinite(value) && value >= 0;
  const gone = typed ? pocket.left - value : 0;
  const loss = !counting && typed && Number(received) > 0 ? cashBackLoss(pocket, value, Number(received)) : 0;
  const spends = counting || loss >= 0.005;

  function submit() {
    const beneficiary: SpendBeneficiary = who === "household" ? { type: "household" } : { type: "member", memberId: who };
    if (!typed) return setError("Enter the amount.");
    if (value > pocket.left) {
      return setError(`Mizan only knows about ${currencyMoney(pocket.left, pocket.currency)}. If you changed more, add that first.`);
    }
    if (!date || date < pocket.lastDate) return setError(`Choose a date from ${dayLabel(pocket.lastDate)} on.`);
    if (counting) {
      onCounted(pocket, { left: value, date, category, beneficiary });
    } else {
      if (value <= 0 || !(Number(received) > 0)) return setError("Enter both amounts.");
      onCashBack(pocket, { amount: value, received: Number(received), keptAsCash: kept, date, category, beneficiary });
    }
    onClose();
  }

  return (
    <Modal title={counting ? "Count what's left" : `Change ${pocket.currency} back`} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <p className="muted">Mizan expects {currencyMoney(pocket.left, pocket.currency)}.</p>
        <div className="form-grid">
          {numberField(counting ? `${pocket.currency} you have now` : `${pocket.currency} you changed`, amount, setAmount)}
          {!counting && numberField(`${householdCurrency} you got`, received, setReceived)}
          <label className="field"><span>Date</span><input aria-label="Date" type="date" required min={pocket.lastDate} max={isoDateOf(today)} value={date} onChange={(event) => setDate(event.target.value)} /></label>
        </div>
        {counting && typed && gone > 0 && (
          <p><strong>{currencyMoney(gone, pocket.currency)} spent</strong>{pocket.currency === householdCurrency ? "." : `, about ${money(gone * pocket.rate)}.`}</p>
        )}
        {counting && typed && gone === 0 && <p>Nothing spent since the last count.</p>}
        {!counting && (
          <label className="field">
            <span>Where did the {householdCurrency} go?</span>
            <select value={kept ? "cash" : "bank"} onChange={(event) => setKept(event.target.value === "cash")}>
              <option value="bank">Into a bank account</option>
              <option value="cash">Kept as cash</option>
            </select>
          </label>
        )}
        {loss >= 0.005 && <p>{money(loss)} was lost on the exchange. Only that counts as spending.</p>}
        {spends && (
          <div className="form-grid">
            <label className="field">
              <span>Category</span>
              <select aria-label="Category" value={category} onChange={(event) => setCategory(event.target.value as CategoryKey)}>
                {choices.map((choice) => <option key={choice.key} value={choice.key}>{choice.label}</option>)}
              </select>
            </label>
            {members.length > 1 && (
              <label className="field">
                <span>Who was it for?</span>
                <select aria-label="Who it was for" value={who} onChange={(event) => setWho(event.target.value)}>
                  <option value="household">Household</option>
                  {members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
                </select>
              </label>
            )}
          </div>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit">Save</Button>
        </div>
      </form>
    </Modal>
  );
}
