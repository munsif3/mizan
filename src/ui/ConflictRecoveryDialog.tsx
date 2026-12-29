import type { ConflictResolution, HouseholdConflict } from "../app/useHouseholdSession";
import { categoryOptions } from "../domain/categories";
import { dayLabel } from "../domain/dates";
import { formatMoney } from "../domain/money";
import { MOVEMENT_OPTIONS } from "../domain/movements";
import type { AppData, Transaction } from "../domain/types";
import type { Clash } from "../household/combineEdits";
import { Button, Modal } from "./bits";

const SHOWN = 4;

const RECORD_NAMES: Record<Exclude<Clash["collection"], "transactions">, string> = {
  settings: "A setting",
  members: "A household member",
  merchantRules: "A merchant’s answer",
  accounts: "An account",
  fixedCosts: "A monthly commitment",
  assetHoldings: "A saving or investment",
  efficiencyPlans: "A saving plan",
  counterparties: "A person",
  customCategories: "A category",
  csvPresets: "A file layout",
  incomeReceipts: "An income record",
  sharedContributions: "A shared payment",
  settlements: "A settlement",
};

/** The answers someone gives about a payment, in words. */
function answers(data: AppData, item: Transaction | undefined): string[] {
  if (!item) return ["Deleted"];
  const { beneficiary, counterpartyId } = item;
  return [
    dayLabel(item.date),
    formatMoney(item.amount, data.settings),
    MOVEMENT_OPTIONS.find((option) => option.kind === item.kind)?.label ?? "",
    categoryOptions(data.settings.customCategories).find((option) => option.key === item.category)?.label ?? "Uncategorized",
    beneficiary.type === "member"
      ? `For ${data.settings.members.find((member) => member.id === beneficiary.memberId)?.name ?? "a member"}`
      : beneficiary.type === "household" ? "For the household" : "For nobody yet",
    counterpartyId ? data.settings.counterparties.find((person) => person.id === counterpartyId)?.name ?? "" : "",
    item.note && `“${item.note}”`,
    item.linkedTransferId ? "Linked to a transfer" : "",
  ];
}

function describe({ local, remote }: HouseholdConflict, { collection, id }: Clash) {
  if (collection !== "transactions") return { name: RECORD_NAMES[collection], mine: "", theirs: "" };
  const [mine, theirs] = [local, remote].map((data) => data.transactions.find((item) => item.id === id));
  const [left, right] = [answers(local, mine), answers(remote, theirs)];
  const differs = (own: string[], other: string[]) =>
    (own.length === 1 || other.length === 1 ? own : own.filter((answer, index) => answer !== other[index]))
      .filter(Boolean).join(", ") || "No note or link";
  return {
    name: (mine ?? theirs)?.description ?? "A payment",
    mine: differs(left, right),
    theirs: differs(right, left),
  };
}

/**
 * Asked only when the same record was changed in two places before either could
 * see the other. Every other edit is already combined, so neither answer can
 * lose more than the records shown here.
 */
export function ConflictRecoveryDialog({
  conflict,
  onResolve,
}: {
  conflict: HouseholdConflict;
  onResolve: (choice: ConflictResolution) => void;
}) {
  const { records } = conflict;
  const one = records.length === 1;
  const what = records.every((record) => record.collection === "transactions") ? "payment" : "record";

  return (
    // Escape and the backdrop keep what is already saved in the cloud.
    <Modal
      title={one ? `The same ${what} was changed twice` : `${records.length} ${what}s were changed twice`}
      onClose={() => onResolve("keep-remote")}
    >
      <p className="muted">
        You changed {one ? "it" : "them"} here, and {one ? "it was" : "they were"} also changed on another device.
        All your other changes are already combined.
      </p>
      <ul className="conflict-list">
        {records.slice(0, SHOWN).map((record) => {
          const { name, mine, theirs } = describe(conflict, record);
          return (
            <li key={`${record.collection}/${record.id}`}>
              <strong>{name}</strong>
              {mine && <span><span className="soft-label">Yours</span> {mine}</span>}
              {theirs && <span><span className="soft-label">Other device</span> {theirs}</span>}
            </li>
          );
        })}
        {records.length > SHOWN && <li>and {records.length - SHOWN} more</li>}
      </ul>
      <div className="modal-actions">
        <Button variant="secondary" onClick={() => onResolve("keep-remote")}>Use the other device’s</Button>
        <Button variant="primary" onClick={() => onResolve("keep-local")}>Keep mine</Button>
      </div>
    </Modal>
  );
}
