import type { ComponentProps, CSSProperties } from "react";
import type { Phone } from "../app/usePhone";
import { monthCompletenessLabel, type AccountCoverageRow, type MonthCompleteness } from "../domain/accountCoverage";
import { dayLabel, fullMonthLabel, monthName } from "../domain/dates";
import { BalanceInstrument } from "./BalanceInstrument";
import { Button, Disclosure, MoneyValue } from "./bits";
import { closeBlockers, useHomeViewModel, type HomeViewModel, type HomeViewProps } from "./HomeView";
import { CashCard } from "./CashCard";
import { PhoneCard, PhoneQuestion } from "./PhoneCard";

function ordinal(day: number): string {
  const remainder = day % 100;
  if (remainder >= 11 && remainder <= 13) return `${day}th`;
  if (day % 10 === 1) return `${day}st`;
  if (day % 10 === 2) return `${day}nd`;
  if (day % 10 === 3) return `${day}rd`;
  return `${day}th`;
}

export function BalanceConfidenceChip({
  rows,
  hasActivity,
  completeness,
  title,
  onClick,
}: {
  rows: AccountCoverageRow[];
  hasActivity: boolean;
  completeness?: MonthCompleteness;
  title: string;
  onClick: () => void;
}) {
  const current = rows.filter((row) => row.status === "current").length;
  const state = completeness
    ? !completeness.rows.length ? "empty" : completeness.complete ? "full" : "partial"
    : !hasActivity ? "empty" : current === rows.length ? "full" : "partial";
  const label = completeness
    ? !completeness.rows.length ? "Coverage unknown" : completeness.complete ? "Month complete" : "Month provisional"
    : state === "empty"
    ? "Not yet measured"
    : state === "full"
      ? "Fully measured"
      : `Partly measured · ${current} of ${rows.length} accounts`;

  return (
    <button
      type="button"
      className={`balance-confidence-chip ${state}`}
      title={title}
      onClick={onClick}
    >
      {state === "partial" && <span className="balance-confidence-dot" aria-hidden="true" />}
      {label}
    </button>
  );
}

function Segment({
  className,
  label,
  value,
  income,
  money,
  hidden,
}: {
  className: string;
  label: string;
  value: number;
  income: number;
  money: (value: number) => string;
  hidden: boolean;
}) {
  const width = income > 0 ? Math.max(0, Math.min(100, value / income * 100)) : 0;
  const showLabel = width >= 9;
  return (
    <div
      role="img"
      aria-label={`${label}: ${hidden ? "financial value hidden" : money(value)}`}
      className={`accounted-segment ${className}${showLabel ? "" : " compact"}`}
      style={{ "--segment-width": `${width}%` } as CSSProperties}
    >
      {showLabel && (
        <>
          <span>{label}</span>
          <strong><MoneyValue formatted={money(value)} hidden={hidden} /></strong>
        </>
      )}
    </div>
  );
}

function AccountedForBar({ model }: { model: HomeViewModel }) {
  const { s, hasActivity, measurementExposure: exposure, money, financialValuesHidden } = model;
  const overPlan = Math.max(0, s.totalSpend - s.targetSpend);
  const spent = Math.max(0, s.attribution.recordedSpend);
  const saved = Math.max(0, s.projectedSaved);
  const plannedLeft = Math.max(0, Math.max(0, s.targetSpend - s.totalSpend) - exposure.amount);
  const leftInPlan = Math.max(
    0,
    plannedLeft + (s.incomeTotal - spent - exposure.amount - plannedLeft - saved),
  );
  const exposureWidth = s.incomeTotal > 0
    ? Math.max(0, Math.min(100, exposure.amount / s.incomeTotal * 100))
    : 0;

  return (
    <section className="accounted-card" aria-label="Income accounted for">
      <span className="mz-eyebrow">
        <MoneyValue formatted={money(s.incomeTotal)} hidden={financialValuesHidden} /> income, accounted for
      </span>
      {!hasActivity ? (
        <div className="accounted-bar entirely-unmeasured">
          <span className="sr-only">No activity has been measured</span>
          <div className="accounted-segment unmeasured full" />
        </div>
      ) : overPlan > 0 ? (
        <div className="accounted-bar over-plan">
          <div className="accounted-segment danger full">
            <span>Over the plan by</span>
            <strong><MoneyValue formatted={money(overPlan)} hidden={financialValuesHidden} /></strong>
          </div>
        </div>
      ) : (
        <div className="accounted-bar">
          <Segment
            className="spent"
            label="Spent"
            value={spent}
            income={s.incomeTotal}
            money={money}
            hidden={financialValuesHidden}
          />
          {exposure.amount > 0 && (
            <div
              role="img"
              aria-label="Unmeasured spending bound"
              className="accounted-segment unmeasured"
              style={{ "--segment-width": `${exposureWidth}%` } as CSSProperties}
            />
          )}
          <Segment
            className="left-in-plan"
            label="Left in plan"
            value={leftInPlan}
            income={s.incomeTotal}
            money={money}
            hidden={financialValuesHidden}
          />
          <Segment
            className="saved"
            label="Saved"
            value={saved}
            income={s.incomeTotal}
            money={money}
            hidden={financialValuesHidden}
          />
        </div>
      )}
      <div className="accounted-legend">
        <span className="accounted-hollow-swatch" aria-hidden="true" />
        <span>
          The empty box is spending Mizan believes exists but has <strong>not read</strong>. It is drawn hollow on
          purpose — it is never filled in with an estimate.
        </span>
      </div>
    </section>
  );
}

function Verdict({ model }: { model: HomeViewModel }) {
  const {
    s, solo, hasActivity, money, financialValuesHidden, measurementExposure: exposure, dataNeedsUpdate: behind,
  } = model;
  const promised = s.incomeTotal * s.targetSaveRate / 100;
  const exposedAccount = exposure.accounts[0];
  const missingBasis = exposure.accounts.some((row) => row.status === "missing");

  return (
    <div className="balance-verdict">
      <h1 className="mz-display-xl">
        {!hasActivity ? (
          <>{fullMonthLabel(s.month)} hasn&apos;t been measured yet.</>
        ) : (
          <>
            You&apos;ve saved{" "}
            <MoneyValue className="balance-saved-value" formatted={money(s.projectedSaved)} hidden={financialValuesHidden} />
            {" "}of the{" "}
            <MoneyValue className="balance-promised-value" formatted={money(promised)} hidden={financialValuesHidden} />
            {" "}you promised {solo ? "yourself" : "each other"}.
          </>
        )}
      </h1>
      {hasActivity && (
        <p className="balance-boundary mz-body-l">
          {!s.isCurrentMonth && !model.completeness.complete && "Provisional totals. "}
          Measured, not projected — every rupee above traces to a line in your ledger dated on or before{" "}
          <strong>{dayLabel(s.latestTransactionDate)}</strong>.
          {behind && exposedAccount && exposure.amount > 0 && (
            <>
              {" "}{exposedAccount.ownerLabel}&apos;s {exposedAccount.account.label}{" "}
              {exposedAccount.status === "missing"
                ? "has never been confirmed"
                : `hasn't been read since the ${ordinal(Number(exposedAccount.throughDate.slice(8, 10)))}`}
              , so {missingBasis ? "at least" : "up to"}{" "}
              <strong className="balance-exposure-value">
                <MoneyValue formatted={money(exposure.amount)} hidden={financialValuesHidden} />
              </strong>{" "}
              of spending may still be missing.
            </>
          )}
          {behind && (!exposedAccount || exposure.amount === 0) && " Account coverage is incomplete; spending may still be missing."}
        </p>
      )}
    </div>
  );
}

/** The only thing Balance asks for. Everything else waits in The Books. */
function NextStepCard({ model }: { model: HomeViewModel }) {
  const { monthlyClose: close, onOpenMonthlyClose, onOpenImport } = model;
  if (!close || !onOpenMonthlyClose) return null;
  const month = monthName(close.month);
  const { stage, completeness, questionCount, nextDate } = close;

  if (stage === "closed" || stage === "wait") {
    return (
      <section className="balance-action-card calm" data-close-stage={stage}>
        <h2 className="mz-display-m">
          {stage === "closed" ? `${month} is closed.` : `${month}'s last statement isn't out yet.`}
        </h2>
        <p className="mz-body">
          Nothing to do until {nextDate ? `about ${dayLabel(nextDate)}` : "the next statements arrive"}.
        </p>
        <button type="button" className="link-button" onClick={onOpenMonthlyClose}>
          {stage === "closed" ? "See the receipt" : "Start early"}
        </button>
      </section>
    );
  }

  if (stage === "upload") {
    const missing = completeness.rows.filter((row) => row.status !== "covered" && row.status !== "manual");
    return (
      <section className="balance-action-card" data-close-stage={stage}>
        <span className="mz-eyebrow">Next step</span>
        <h2 className="mz-display-m">
          {missing.length > 1 ? `Upload statements for ${missing.length} accounts` : `Upload ${month}'s statement`}
        </h2>
        {missing.length > 0 && (
          <ul className="balance-missing-list">
            {missing.map((row) => (
              <li key={row.account.id}>
                <strong>{row.account.label}</strong>
                <span>{row.throughDate ? `after ${dayLabel(row.throughDate)}` : `up to ${dayLabel(row.requiredThroughDate)}`}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="balance-action-buttons">
          <Button variant="primary" onClick={onOpenImport}>Upload statements</Button>
          {missing.length > 0 && (
            <button type="button" className="link-button" onClick={onOpenMonthlyClose}>Don&apos;t have one?</button>
          )}
        </div>
      </section>
    );
  }

  // Income answers belong to the month on screen, so only ask here when that is the one being closed.
  const blocker = model.s.month === close.month ? closeBlockers(model)[0] : undefined;
  if (stage === "read" && blocker?.target.kind === "button") {
    return (
      <section className="balance-action-card" data-close-stage={stage} data-action-family={blocker.family}>
        <span className="mz-eyebrow">Next step</span>
        <h2 className="mz-display-m">{blocker.title}</h2>
        <p className="mz-body">{blocker.body}</p>
        <div className="balance-action-buttons">
          <Button variant="primary" onClick={blocker.target.onSelect}>{blocker.target.label}</Button>
        </div>
      </section>
    );
  }

  return (
    <section className="balance-action-card" data-close-stage={stage}>
      <span className="mz-eyebrow">Next step</span>
      <h2 className="mz-display-m">
        {stage === "questions" ? `Answer ${questionCount} question${questionCount === 1 ? "" : "s"}` : `Read ${month}`}
      </h2>
      <p className="mz-body">
        {stage === "questions"
          ? "The rest is already sorted. What you answer now is remembered."
          : `One page${completeness.complete ? "" : ", marked provisional"}, then ${month} is closed.`}
      </p>
      <div className="balance-action-buttons">
        <Button variant="primary" onClick={onOpenMonthlyClose}>
          {stage === "questions" ? "Start" : `Read ${month}`}
        </Button>
      </div>
    </section>
  );
}

function SettleUpCard({
  model,
  onOpenBooks,
}: {
  model: HomeViewModel;
  onOpenBooks: () => void;
}) {
  if (model.solo || !model.showSettlement) return null;
  const transfers = [...model.s.transfers].sort((left, right) => right.amount - left.amount);
  const transfer = transfers[0];
  return (
    <section className="balance-settle-card">
      <span className="mz-eyebrow">Between you</span>
      {transfer ? (
        <>
          <p className="mz-display-s">
            {transfer.fromName} owes {transfer.toName}{" "}
            <strong><MoneyValue formatted={model.money(transfer.amount)} hidden={model.financialValuesHidden} /></strong>.
          </p>
          <p className="mz-body-s">
            This comes from recorded responsibility and who actually paid. Settling later writes a transfer to the
            ledger — it doesn&apos;t alter either month.
          </p>
          <div className="balance-settle-actions">
            {model.onMarkSettled && (
              <Button variant="primary" onClick={() => void model.onMarkSettled!(transfer)}>Mark settled</Button>
            )}
            <Button variant="secondary" onClick={onOpenBooks}>See the working</Button>
            {model.canUndoLastSettlement && model.onUndoLastSettlement && (
              <button type="button" className="link-button" onClick={() => void model.onUndoLastSettlement!()}>
                Undo last settlement
              </button>
            )}
            {transfers.length > 1 && (
              <button type="button" className="link-button" onClick={onOpenBooks}>+{transfers.length - 1} more</button>
            )}
          </div>
        </>
      ) : (
        <>
          <p className="mz-display-s">You two are square.</p>
          {model.canUndoLastSettlement && model.onUndoLastSettlement && (
            <div className="balance-settle-actions">
              <button type="button" className="link-button" onClick={() => void model.onUndoLastSettlement!()}>
                Undo last settlement
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function BalanceContent({
  model,
  phone,
  onOpenPhone,
  cash,
  onOpenBooks,
}: {
  model: HomeViewModel;
  phone?: Phone | null;
  onOpenPhone?: () => void;
  cash?: ComponentProps<typeof CashCard>;
  onOpenBooks: () => void;
}) {
  const { s, onOpenSettings, completeness } = model;
  if (!s.incomeItems.length) {
    return (
      <section className="balance-onboarding">
        <span className="mz-eyebrow">Setup</span>
        <h1 className="mz-display-l">Start with your income</h1>
        <p className="mz-body-l">
          Add the income you can actually plan with. Mizan will use it to measure this month against the promise you set.
        </p>
        <Button
          variant="primary"
          onClick={() => onOpenSettings({ tab: "household", section: "income" })}
        >
          Add income
        </Button>
      </section>
    );
  }

  const phoneProps = (reader: Phone) => ({
    phone: reader, money: model.money, hidden: Boolean(model.financialValuesHidden), onOpen: () => onOpenPhone?.(),
  });
  return (
    <main className="balance-view">
      {phone && onOpenPhone && <PhoneQuestion {...phoneProps(phone)} />}
      <NextStepCard model={model} />
      <Verdict model={model} />
      {cash && <CashCard {...cash} />}
      {phone && onOpenPhone && <PhoneCard {...phoneProps(phone)} />}
      <SettleUpCard model={model} onOpenBooks={onOpenBooks} />
      <Disclosure
        title="How this adds up"
        summary={`${monthName(s.month)} is ${completeness.complete ? "complete" : s.isCurrentMonth ? "still in progress" : "provisional"}`}
      >
        <div className="balance-main">
          <BalanceInstrument
            summary={s}
            history={model.history}
            money={model.money}
            percent={model.percent}
            financialValuesHidden={model.financialValuesHidden}
          />
          <AccountedForBar model={model} />
        </div>
        <section className="home-panel" aria-label="Selected month completeness">
          <span className="mz-eyebrow">{fullMonthLabel(s.month)} · {completeness.complete ? "complete" : "provisional"}</span>
          <p className="mz-body-s">{monthCompletenessLabel(completeness)}</p>
          {completeness.rows.length > 0 && (
            <div className="coverage-list">
              {completeness.rows.map((row) => (
                <div className="coverage-row" key={row.account.id} data-status={row.status}>
                  <strong>{row.account.label}</strong>
                  <span>{row.status === "manual" ? "Manual · does not block" : row.status === "covered"
                    ? `Covered through ${dayLabel(row.requiredThroughDate)}`
                    : `Needs coverage through ${dayLabel(row.requiredThroughDate)} · ${row.throughDate ? `confirmed through ${dayLabel(row.throughDate)}` : "not confirmed"}`}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </Disclosure>
      <button type="button" className="link-button balance-books-link" onClick={onOpenBooks}>Open the books</button>
    </main>
  );
}

export function BalanceView({
  phone,
  onOpenPhone,
  cash,
  onOpenBooks,
  ...props
}: HomeViewProps & {
  /** Present only inside the Android app. */
  phone?: Phone | null;
  onOpenPhone?: () => void;
  cash?: ComponentProps<typeof CashCard>;
  onOpenBooks: () => void;
}) {
  return <BalanceContent model={useHomeViewModel(props)} phone={phone} onOpenPhone={onOpenPhone} cash={cash} onOpenBooks={onOpenBooks} />;
}
