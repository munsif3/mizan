import type { ComponentProps, CSSProperties } from "react";
import type { Phone } from "../app/usePhone";
import { monthCompletenessLabel, type AccountCoverageRow, type MonthCompleteness } from "../domain/accountCoverage";
import { dayLabel, fullMonthLabel, monthName } from "../domain/dates";
import { BalanceInstrument } from "./BalanceInstrument";
import { ApartFigures } from "./ApartFigures";
import { MissingAnswers } from "./MissingAnswers";
import { Button, Disclosure, MoneyValue } from "./bits";
import { closeBlockers, useHomeViewModel, type HomeViewModel, type HomeViewProps } from "./HomeView";
import { CashCard } from "./CashCard";
import { PhoneCard, PhoneQuestion } from "./PhoneCard";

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

/** This month's income, split into parts that add up to it. Spending nobody has read stays a hollow box, never a guess. */
function AccountedForBar({ model }: { model: HomeViewModel }) {
  const { s, hasActivity, measurementExposure: exposure, money, financialValuesHidden: hidden } = model;
  const amount = (value: number) => <MoneyValue formatted={money(value)} hidden={hidden} />;
  const known = s.promise.verdict !== "unknown";
  const overPlan = known ? Math.max(0, s.totalSpend - s.targetSpend) : 0;
  const spent = Math.max(0, s.cardSpend);
  const saved = Math.max(0, s.projectedSaved);
  const toCome = Math.max(0, s.incomeTotal - spent - s.projectedSaved);
  // Whatever has not been read can only have come out of what looks saved.
  const unread = Math.min(exposure.amount, saved);
  const parts = [
    { key: "spent", label: s.isCurrentMonth ? "Spent so far" : "Spent", value: spent, drawn: spent },
    { key: "to-come", label: s.isCurrentMonth ? "Still to come at this pace" : "Planned, not seen yet", value: toCome, drawn: toCome },
    { key: "saved", label: !known ? "Left, as far as Mizan knows" : s.isCurrentMonth ? "On pace to save" : "Saved", value: saved, drawn: saved - unread },
  ].filter((part) => part.value > 0);
  const width = (value: number) => ({
    "--segment-width": `${s.incomeTotal > 0 ? Math.max(0, Math.min(100, value / s.incomeTotal * 100)) : 0}%`,
  } as CSSProperties);

  return (
    <section className="accounted-card" aria-label="Income accounted for">
      <p className="mz-body"><strong>{amount(s.incomeTotal)}</strong> income</p>
      {!hasActivity ? (
        <div className="accounted-bar entirely-unmeasured">
          <span className="sr-only">No activity has been measured</span>
          <div className="accounted-segment unmeasured full" />
        </div>
      ) : (
        <>
          <div className="accounted-bar">
            {parts.map((part) => (
              <div
                key={part.key}
                role="img"
                aria-label={`${part.label}: ${hidden ? "financial value hidden" : money(part.value)}`}
                className={`accounted-segment ${part.key}`}
                style={width(part.drawn)}
              />
            ))}
            {unread > 0 && (
              <div role="img" aria-label="Spending that may be missing" className="accounted-segment unmeasured" style={width(unread)} />
            )}
          </div>
          <dl className="accounted-parts">
            {parts.map((part) => <div key={part.key} className={part.key}><dt>{part.label}</dt><dd>{amount(part.value)}</dd></div>)}
            {exposure.amount > 0 && (
              <div className="unmeasured">
                <dt>Not read yet, so it may be missing</dt>
                <dd>{exposure.accounts.some((row) => row.status === "missing") ? "at least" : "up to"} {amount(exposure.amount)}</dd>
              </div>
            )}
          </dl>
          {overPlan > 0 && <p className="accounted-over">Over the plan by {amount(overPlan)}</p>}
        </>
      )}
    </section>
  );
}

/** Undertakings the promise is not judged on, and what of them the household paid itself. */
function ApartCard({ model }: { model: HomeViewModel }) {
  const { s, money, financialValuesHidden: hidden } = model;
  const amount = (value: number) => <MoneyValue formatted={money(value)} hidden={hidden} />;
  if (!s.apart.length) return null;
  return (
    <section className="balance-apart-card" aria-label="Kept apart from your promise">
      <span className="mz-eyebrow">Kept apart from your promise</span>
      {s.apart.map((row) => (
        <div key={row.key}>
          <h2 className="mz-display-s">{row.name}</h2>
          <p className="mz-body">
            {row.paid > 0 && <>{amount(row.paid)} paid</>}
            {row.paid > 0 && row.given > 0 && ", "}
            {row.given > 0 && <>{amount(row.given)} given to you for it</>} in {monthName(s.month)}.
          </p>
          <ApartFigures row={row.soFar} money={money} hidden={Boolean(hidden)} />
        </div>
      ))}
    </section>
  );
}

/** What the scales assume and what they have not read. */
function Boundary({ model }: { model: HomeViewModel }) {
  const { s, hasActivity, money, financialValuesHidden, measurementExposure: exposure, dataNeedsUpdate: behind } = model;
  if (!hasActivity) return null;
  const exposed = exposure.accounts[0];
  const provisional = !s.isCurrentMonth && !model.completeness.complete;
  return (
    <>
      <p className="balance-boundary">
        {s.isCurrentMonth && <>If {monthName(s.month)} carries on like this. </>}
        {provisional && "Provisional totals. "}
        Counted up to {dayLabel(s.latestTransactionDate)}.
      </p>
      {behind && (
        <p className="balance-unread">
          <span className="accounted-hollow-swatch" aria-hidden="true" />
          <span>
            {exposed && exposure.amount > 0 ? (
              <>
                {exposed.ownerLabel}&apos;s {exposed.account.label}{" "}
                {exposed.status === "missing" ? "hasn't been read yet" : `hasn't been read since ${dayLabel(exposed.throughDate)}`}.{" "}
                {exposure.accounts.some((row) => row.status === "missing") ? "At least" : "Up to"}{" "}
                <MoneyValue formatted={money(exposure.amount)} hidden={financialValuesHidden} /> of spending may be missing.
              </>
            ) : "Some accounts aren't up to date, so spending may be missing."}
          </span>
        </p>
      )}
    </>
  );
}

/** The only thing Balance asks for, unless the phone has a question: then this one waits its turn, unfilled. */
function NextStepCard({ model, quiet }: { model: HomeViewModel; quiet: boolean }) {
  const { monthlyClose: close, onOpenMonthlyClose, onOpenImport } = model;
  if (!close || !onOpenMonthlyClose) return null;
  const month = monthName(close.month);
  const { stage, completeness, questionCount, nextDate } = close;
  const variant = quiet ? "secondary" : "primary";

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
          <Button variant={variant} onClick={onOpenImport}>Upload statements</Button>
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
          <Button variant={variant} onClick={blocker.target.onSelect}>{blocker.target.label}</Button>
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
        <Button variant={variant} onClick={onOpenMonthlyClose}>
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
          <div className="balance-settle-actions">
            {model.onMarkSettled && (
              <Button variant="secondary" onClick={() => void model.onMarkSettled!(transfer)}>Mark settled</Button>
            )}
            <button type="button" className="link-button" onClick={onOpenBooks}>See the working</button>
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
    <div className="balance-view">
      <BalanceInstrument
        summary={s}
        hasActivity={model.hasActivity}
        money={model.money}
        financialValuesHidden={Boolean(model.financialValuesHidden)}
      >
        <MissingAnswers model={model} />
        <Boundary model={model} />
      </BalanceInstrument>
      {phone && onOpenPhone && <PhoneQuestion {...phoneProps(phone)} />}
      <NextStepCard model={model} quiet={Boolean(phone?.reading?.questions.length)} />
      <ApartCard model={model} />
      {cash && <CashCard {...cash} />}
      {phone && onOpenPhone && <PhoneCard {...phoneProps(phone)} />}
      <SettleUpCard model={model} onOpenBooks={onOpenBooks} />
      <Disclosure
        title="How this adds up"
        summary={`${monthName(s.month)} is ${completeness.complete ? "complete" : s.isCurrentMonth ? "still in progress" : "provisional"}`}
      >
        <AccountedForBar model={model} />
        <section aria-label="Selected month completeness">
          <h3>{fullMonthLabel(s.month)} · {completeness.complete ? "complete" : "provisional"}</h3>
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
    </div>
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
