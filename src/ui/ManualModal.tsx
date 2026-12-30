import { useState } from "react";
import { beneficiaryForAccount } from "../domain/accounts";
import { spendingCategoryOptions } from "../domain/categories";
import { isoDateOf } from "../domain/dates";
import { normalizeCurrency } from "../domain/money";
import { isSpendKind, kindNeedsCategory, kindNeedsCounterparty, MOVEMENT_OPTIONS } from "../domain/movements";
import type { Account, AssetHolding, CategoryKey, Counterparty, CustomCategory, Member, MovementKind, SpendBeneficiary } from "../domain/types";
import { Button, Modal } from "./bits";

export interface ManualEntry {
  date: string;
  description: string;
  amount: number;
  category: CategoryKey;
  beneficiary: SpendBeneficiary;
  beneficiarySource?: "account_default";
  account: string;
  accountId?: string;
  note: string;
  kind: MovementKind;
  counterpartyId?: string;
  holdingId?: string;
  /** The amount is in this currency, worth this much of the household's. */
  foreign?: { currency: string; rate: number };
}

const OTHER_ACCOUNT = "__other__";

export function ManualModal({
  accounts,
  members,
  customCategories,
  counterparties,
  assetHoldings = [],
  householdCurrency = "",
  fxRates = {},
  onAdd,
  onForeignCash,
  onClose,
}: {
  accounts: Account[];
  members: Member[];
  customCategories: CustomCategory[];
  counterparties: Counterparty[];
  assetHoldings?: AssetHolding[];
  householdCurrency?: string;
  fxRates?: Record<string, number>;
  onAdd: (entry: ManualEntry) => void;
  onForeignCash?: () => void;
  onClose: () => void;
}) {
  const categoryChoices = spendingCategoryOptions(customCategories);
  const [date, setDate] = useState(() => isoDateOf(new Date()));
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState<CategoryKey>("food");
  const configuredAccounts = accounts.filter((account) => account.label.trim());
  // A one-member household resolves the beneficiary to that member, so the
  // "for whom?" question is dropped and left to the account default.
  const solo = members.length === 1;
  const initialAccount = configuredAccounts[0];
  const initialBeneficiary = beneficiaryForAccount(initialAccount, members);
  const beneficiaryValue = (value: SpendBeneficiary) => value.type === "member" ? `member:${value.memberId}` : value.type;
  const [beneficiary, setBeneficiary] = useState(beneficiaryValue(initialBeneficiary));
  const [beneficiaryTouched, setBeneficiaryTouched] = useState(false);
  const [accountChoice, setAccountChoice] = useState(initialAccount?.id ?? OTHER_ACCOUNT);
  const [otherAccount, setOtherAccount] = useState("Cash");
  const [note, setNote] = useState("");
  const [kind, setKind] = useState<MovementKind>("expense");
  const [showType, setShowType] = useState(false);
  const [counterpartyId, setCounterpartyId] = useState("");
  const [holdingId, setHoldingId] = useState("");
  const [error, setError] = useState("");
  const [typedRates, setTypedRates] = useState<Record<string, string>>({});
  const household = normalizeCurrency(householdCurrency);
  const accountCurrency = normalizeCurrency(configuredAccounts.find((account) => account.id === accountChoice)?.currency, household);
  const foreignCurrency = household && accountCurrency !== household ? accountCurrency : "";
  const rate = typedRates[foreignCurrency] ?? String(fxRates[foreignCurrency] ?? "");

  const showCategory = kindNeedsCategory(kind);
  const showCounterparty = kindNeedsCounterparty(kind);

  function submit() {
    const value = Number(amount);
    if (!date) {
      setError("Choose a transaction date.");
      return;
    }
    if (!description.trim()) {
      setError("Add a short description.");
      return;
    }
    if (!Number.isFinite(value) || value <= 0) {
      setError("Enter an amount greater than zero.");
      return;
    }
    if (foreignCurrency && !(Number(rate) > 0)) {
      setError(`Enter what 1 ${foreignCurrency} was worth in ${household}.`);
      return;
    }
    if (isSpendKind(kind) && !solo && beneficiary === "unassigned") {
      setError("Choose who this spending was for.");
      return;
    }
    if (kind === "investment_transfer" && !holdingId) {
      setError("Choose the asset holding receiving this investment.");
      return;
    }
    const selectedAccount = configuredAccounts.find((candidate) => candidate.id === accountChoice);
    const account = selectedAccount?.label.trim() ?? otherAccount.trim();
    if (!account) {
      setError("Enter an account name.");
      return;
    }
    const accountDefault = beneficiaryForAccount(selectedAccount, members);
    const usesAccountDefault = !beneficiaryTouched
      && accountDefault.type !== "unassigned"
      && beneficiaryValue(accountDefault) === beneficiary;
    onAdd({
      date,
      description: description.trim(),
      amount: value,
      category: showCategory ? category : "uncategorized",
      beneficiary: isSpendKind(kind)
        ? beneficiary === "household"
          ? { type: "household" }
          : { type: "member", memberId: beneficiary.slice("member:".length) }
        : { type: "unassigned" },
      ...(isSpendKind(kind) && usesAccountDefault ? { beneficiarySource: "account_default" as const } : {}),
      account,
      ...(selectedAccount ? { accountId: selectedAccount.id } : {}),
      note: note.trim(),
      kind,
      counterpartyId: showCounterparty && counterpartyId ? counterpartyId : undefined,
      holdingId: kind === "investment_transfer" && holdingId ? holdingId : undefined,
      ...(foreignCurrency ? { foreign: { currency: foreignCurrency, rate: Number(rate) } } : {}),
    });
    onClose();
  }

  return (
    <Modal title="Add transaction" onClose={onClose}>
      {onForeignCash && <button type="button" className="link-button" onClick={onForeignCash}>Changed money into another currency?</button>}
      <form onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <div className="form-grid">
        <label className="field"><span>Date</span><input aria-label="Date" type="date" required value={date} onChange={(event) => setDate(event.target.value)} /></label>
        <label className="field"><span>Amount{foreignCurrency && ` in ${foreignCurrency}`}</span><input aria-label="Amount" type="number" min="0.01" step="0.01" inputMode="decimal" required value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
      </div>
      {foreignCurrency && (
        <label className="field">
          <span>{household} for 1 {foreignCurrency}</span>
          <input
            type="number"
            min="0"
            step="any"
            inputMode="decimal"
            required
            value={rate}
            onChange={(event) => setTypedRates((typed) => ({ ...typed, [foreignCurrency]: event.target.value }))}
          />
        </label>
      )}
      <label className="field"><span>Description</span><input aria-label="Description" required value={description} onChange={(event) => setDescription(event.target.value)} /></label>
      <div className="form-grid">
        {showCategory ? (
          <label className="field">
            <span>Category</span>
            <select aria-label="Category" value={category} onChange={(event) => setCategory(event.target.value as CategoryKey)}>
              {categoryChoices.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
            </select>
          </label>
        ) : (
          <span className="field" />
        )}
        {showType || kind !== "expense" ? (
          <label className="field">
            <span>Movement</span>
            <select aria-label="Movement" value={kind} onChange={(event) => setKind(event.target.value as MovementKind)}>
              {MOVEMENT_OPTIONS.map((option) => <option key={option.kind} value={option.kind}>{option.label}</option>)}
            </select>
          </label>
        ) : (
          <div className="field">
            <button
              type="button"
              className="link-button"
              aria-label="Change movement from Expense"
              onClick={() => setShowType(true)}
            >
              Expense · Change movement
            </button>
          </div>
        )}
      </div>
      {isSpendKind(kind) && !solo && (
        <label className="field">
          <span>Who was it for?</span>
          <select aria-label="Who it was for" value={beneficiary} onChange={(event) => {
            setBeneficiary(event.target.value);
            setBeneficiaryTouched(true);
          }}>
            <option value="unassigned" disabled>Choose who it was for</option>
            <option value="household">Household</option>
            {members.map((member) => <option key={member.id} value={`member:${member.id}`}>{member.name}</option>)}
          </select>
        </label>
      )}
      {showCounterparty && (
        <label className="field">
          <span>Person</span>
          <select aria-label="Counterparty" value={counterpartyId} onChange={(event) => setCounterpartyId(event.target.value)}>
            <option value="">Unspecified</option>
            {counterparties.map((cp) => <option key={cp.id} value={cp.id}>{cp.name}</option>)}
          </select>
        </label>
      )}
      {kind === "investment_transfer" && (
        <label className="field">
          <span>Asset holding</span>
          <select aria-label="Asset holding" value={holdingId} onChange={(event) => setHoldingId(event.target.value)}>
            <option value="">Choose holding</option>
            {assetHoldings.filter((holding) => holding.status !== "closed").map((holding) => (
              <option value={holding.id} key={holding.id}>{holding.label}</option>
            ))}
          </select>
        </label>
      )}
      <div className="form-grid">
        <div className="field">
          <span>Account</span>
          <select aria-label="Account" value={accountChoice} onChange={(event) => {
            const value = event.target.value;
            setAccountChoice(value);
            if (!beneficiaryTouched) {
              const selected = configuredAccounts.find((candidate) => candidate.id === value);
              setBeneficiary(beneficiaryValue(beneficiaryForAccount(selected, members)));
            }
          }}>
            {configuredAccounts.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
            <option value={OTHER_ACCOUNT}>Other / unregistered</option>
          </select>
          {accountChoice === OTHER_ACCOUNT && (
            <input
              aria-label="Account name"
              required
              value={otherAccount}
              onChange={(event) => setOtherAccount(event.target.value)}
            />
          )}
        </div>
        <label className="field"><span>Note</span><input aria-label="Note" value={note} onChange={(event) => setNote(event.target.value)} /></label>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions">
        <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit">Add transaction</Button>
      </div>
      </form>
    </Modal>
  );
}
