import { Check, Upload } from "lucide-react";
import { closingDayForAccount, computeAccountCoverage, monthCompleteness, type AccountCoverageRow } from "../domain/accountCoverage";
import { dayInMonth, isoDateOf, monthName } from "../domain/dates";
import type { TextFill } from "../domain/phoneTexts";
import type { MonthSummary } from "../domain/summary";
import type { Account, Member, Transaction } from "../domain/types";
import type { AccountCoverageConfirmation } from "./AccountCoverageConfirm";
import { Button } from "./bits";

function dateLabel(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day) return date || "not confirmed";
  return new Intl.DateTimeFormat("en", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

function ordinal(day: number): string {
  const remainder = day % 100;
  if (remainder >= 11 && remainder <= 13) return `${day}th`;
  if (day % 10 === 1) return `${day}st`;
  if (day % 10 === 2) return `${day}nd`;
  if (day % 10 === 3) return `${day}rd`;
  return `${day}th`;
}

function daysSince(confirmedAt: string | undefined, today: Date): number | null {
  if (!confirmedAt) return null;
  const timestamp = Date.parse(confirmedAt);
  if (!Number.isFinite(timestamp)) return null;
  const confirmed = new Date(timestamp);
  const todayStart = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const confirmedStart = Date.UTC(confirmed.getFullYear(), confirmed.getMonth(), confirmed.getDate());
  return Math.max(0, Math.floor((todayStart - confirmedStart) / 86_400_000));
}

function ownerMember(row: AccountCoverageRow, members: Member[]): Member | undefined {
  return members.find((member) => member.id === row.account.owner);
}

function accountTransactions(account: Account, transactions: Transaction[]): Transaction[] {
  return transactions.filter((transaction) => transaction.accountId === account.id
    || (!transaction.accountId && transaction.account.trim().toLocaleLowerCase() === account.label.trim().toLocaleLowerCase()));
}

function accountSubline(
  row: AccountCoverageRow,
  transactions: Transaction[],
  today: Date,
): string {
  if (row.account.cadence?.period === "manual") return "Manually tracked · does not block statement completeness";
  const count = accountTransactions(row.account, transactions).length;
  const closingDay = closingDayForAccount(row.account);
  if (row.status !== "current") {
    const readTo = row.throughDate ? `Read to ${dateLabel(row.throughDate)}` : "Not confirmed yet";
    const usual = !closingDay ? "statement closing day unknown"
      : closingDay > 28 ? "statement usually closes at month end"
        : `statement usually closes the ${ordinal(closingDay)}`;
    return `${readTo} · ${usual}`;
  }
  const addedDays = daysSince(row.account.coverage?.confirmedAt, today);
  const added = addedDays === null
    ? "coverage confirmed"
    : `added ${addedDays} day${addedDays === 1 ? "" : "s"} ago`;
  return `Read to ${dateLabel(row.throughDate)} · ${added} · ${count} row${count === 1 ? "" : "s"}`;
}

function CoverageRow({
  row,
  members,
  transactions,
  today,
  nothingNewThrough,
  textCount,
  onUseTexts,
  onOpenImport,
  onConfirmCoverage,
}: {
  row: AccountCoverageRow;
  members: Member[];
  transactions: Transaction[];
  today: Date;
  /** The last day "Nothing new" vouches for. */
  nothingNewThrough: string;
  /** Movements this account's own bank texts would add, when nothing else can cover it. */
  textCount: number;
  onUseTexts: () => void;
  onOpenImport: (accountId: string) => void;
  onConfirmCoverage: (confirmations: AccountCoverageConfirmation[], source?: "statement" | "manual") => void;
}) {
  const member = ownerMember(row, members);
  const initial = member?.name.trim().charAt(0).toUpperCase() || row.ownerLabel.trim().charAt(0).toUpperCase() || "?";
  const behind = row.status !== "current";
  return (
    <article className={`catch-up-account-row ${behind ? "behind" : "current"}`} data-account-id={row.account.id}>
      <span
        className="catch-up-owner-avatar"
        style={{ background: member?.color ?? "var(--ql-brand)" }}
        title={row.ownerLabel}
        aria-label={row.ownerLabel}
      >
        {initial}
      </span>
      <div className="catch-up-account-copy">
        <strong>{row.account.label}</strong>
        <span className={behind ? "catch-up-behind-copy" : undefined}>
          {accountSubline(row, transactions, today)}
        </span>
      </div>
      {behind ? (
        <div className="catch-up-account-actions">
          {textCount > 0 ? (
            <Button variant="primary" onClick={onUseTexts}>
              Use its bank texts
            </Button>
          ) : (
            <Button variant="primary" onClick={() => onOpenImport(row.account.id)}>
              <Upload size={15} aria-hidden="true" />
              Add it
            </Button>
          )}
          <Button
            variant="secondary"
            onClick={() => onConfirmCoverage([
              { accountId: row.account.id, throughDate: nothingNewThrough },
            ], "manual")}
          >
            Nothing new
          </Button>
        </div>
      ) : (
        <span className="catch-up-current-pill"><Check size={13} strokeWidth={3} aria-hidden="true" />{row.account.cadence?.period === "manual" ? "Manual" : "Current"}</span>
      )}
    </article>
  );
}

export function CatchUpView({
  accounts,
  members,
  transactions,
  summary,
  today = new Date(),
  textFills = [],
  onUseTexts,
  onOpenImport,
  onConfirmCoverage,
}: {
  accounts: Account[];
  members: Member[];
  transactions: Transaction[];
  summary: MonthSummary;
  today?: Date;
  /** What this phone's bank texts can add for this month. Empty in a browser. */
  textFills?: TextFill[];
  onUseTexts?: (fill: TextFill) => void;
  onOpenImport: (accountId?: string) => void;
  onConfirmCoverage: (confirmations: AccountCoverageConfirmation[], source?: "statement" | "manual") => void;
}) {
  const completeness = monthCompleteness(accounts, members, summary.month, today);
  const rows = summary.isCurrentMonth ? computeAccountCoverage(accounts, members, today)
    : completeness.rows.map((row): AccountCoverageRow => ({
      account: row.account, ownerLabel: row.ownerLabel, throughDate: row.throughDate,
      ageDays: null, nextExpectedDate: row.expectedDate,
      status: row.status === "covered" || row.status === "manual" ? "current"
        : row.status === "missing" ? "missing" : "stale",
    }));
  // Closing March says nothing about April, so a finished month vouches only for itself.
  const nothingNewThrough = summary.isCurrentMonth ? isoDateOf(today) : dayInMonth(summary.month, 31);
  const currentCount = rows.filter((row) => row.status === "current").length;
  const behindCount = rows.length - currentCount;
  const month = monthName(summary.month);
  const hollowLabel = behindCount === 0
    ? "all boxes closed"
    : `${behindCount} hollow box${behindCount === 1 ? "" : "es"} left to close`;

  return (
    <div className="catch-up-view">
      <header className="catch-up-header">
        <div className="catch-up-header-copy">
          <span className="mz-eyebrow">Catch up</span>
          <h1 className="mz-display-l">
            {behindCount === 0
              ? `Every account is in for ${month}.`
              : `${behindCount} account${behindCount === 1 ? " is" : "s are"} missing for ${month}.`}
          </h1>
        </div>
        <div className="catch-up-progress" aria-label={`${currentCount} of ${rows.length} accounts current`}>
          <div className="catch-up-progress-boxes">
            {rows.map((row) => <span key={row.account.id} className={row.status === "current" ? "filled" : "hollow"} />)}
          </div>
          <span>{hollowLabel}</span>
        </div>
      </header>

      <div className="catch-up-account-list">
        {rows.map((row) => (
          <CoverageRow
            key={row.account.id}
            row={row}
            members={members}
            transactions={transactions}
            today={today}
            nothingNewThrough={nothingNewThrough}
            textCount={textFills.find((fill) => fill.account.id === row.account.id)?.rows.length ?? 0}
            onUseTexts={() => {
              const fill = textFills.find((item) => item.account.id === row.account.id);
              if (fill) onUseTexts?.(fill);
            }}
            onOpenImport={(accountId) => onOpenImport(accountId)}
            onConfirmCoverage={onConfirmCoverage}
          />
        ))}
        <button
          type="button"
          className="catch-up-dropzone"
          onClick={() => onOpenImport()}
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            onOpenImport();
          }}
        >
          <Upload size={26} strokeWidth={1.7} aria-hidden="true" />
          <strong>Drop any statement here</strong>
          <span>PDF, CSV, or the encrypted files your banks send. Decryption happens on this device — Mizan never uploads the file or the password.</span>
        </button>
      </div>
    </div>
  );
}
