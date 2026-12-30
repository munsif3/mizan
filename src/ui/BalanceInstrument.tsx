import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { fullMonthLabel, monthName } from "../domain/dates";
import type { MonthSummary } from "../domain/summary";
import { MoneyValue } from "./bits";

export function balanceInstrumentTilt(actuallySaved: number, promised: number): number {
  if (!Number.isFinite(actuallySaved) || !Number.isFinite(promised) || promised <= 0) return 0;
  return Math.max(-7, Math.min(7, (promised - actuallySaved) / promised * 20));
}

/** The scales: what the month is saving against what the household promised. The heavier side goes down. */
export function BalanceInstrument({
  summary,
  hasActivity,
  money,
  financialValuesHidden,
  children,
}: {
  summary: MonthSummary;
  hasActivity: boolean;
  money: (value: number) => string;
  financialValuesHidden: boolean;
  /** What the figures leave out or assume. */
  children?: ReactNode;
}) {
  const saved = summary.projectedSaved;
  const { verdict, promised, difference, missingPay, unread } = summary.promise;
  const known = verdict !== "unknown";
  // Pay still to come can only raise the figure, and spending nobody has read can only lower it.
  const bound = Boolean(missingPay.length) === Boolean(unread.length) ? ""
    : (difference > 0) === Boolean(missingPay.length) ? "At least" : "Up to";
  const tilt = hasActivity ? balanceInstrumentTilt(saved, promised) : 0;
  const [displayedTilt, setDisplayedTilt] = useState(0);
  useEffect(() => setDisplayedTilt(tilt), [tilt]);

  // While a month is still running the figure is a forecast, so it never says "saved".
  const savedLabel = summary.isCurrentMonth ? "On pace to save" : "Saved";
  const longClass = (value: number) => money(value).length > 11 ? "long" : undefined;
  const amount = (value: number) => <MoneyValue formatted={money(value)} hidden={financialValuesHidden} currency="small" />;
  const weight = (value: number, className: string) => (
    <strong className={longClass(value)}>
      <MoneyValue className={className} formatted={money(value)} hidden={financialValuesHidden} currency="quiet" />
    </strong>
  );

  return (
    <section className="balance-instrument" aria-label="Savings balance">
      {summary.isCurrentMonth && <p className="balance-instrument-month">{monthName(summary.month)} so far</p>}
      <h1>
        {!hasActivity ? <>{fullMonthLabel(summary.month)} hasn&apos;t been measured yet.</>
          : !known ? <><b>Not known yet</b> <span>whether {summary.isCurrentMonth ? `${monthName(summary.month)} will keep` : `${monthName(summary.month)} kept`} your promise</span></>
          : promised <= 0 ? <><b className={longClass(saved)}>{amount(saved)}</b> <span>{summary.isCurrentMonth ? "on pace to be saved" : "saved"}</span></>
          : difference === 0 ? <><b>Level</b> <span>with your promise</span></>
          : <>{bound && <span>{bound} </span>}<b className={longClass(difference)}>{amount(Math.abs(difference))}</b> <span>{difference > 0 ? "ahead of" : "short of"} your promise</span></>}
      </h1>
      {hasActivity && known && promised > 0 && (
        <div className="balance-instrument-stage">
          <div
            className="balance-instrument-beam"
            style={{ "--balance-tilt": `${displayedTilt}deg`, "--balance-counter-tilt": `${-displayedTilt}deg` } as CSSProperties}
          >
            <div className="balance-instrument-weight saved">
              <span>{savedLabel}</span>
              {weight(saved, "balance-saved-value")}
            </div>
            <div className="balance-instrument-weight promised">
              <span>You promised</span>
              {weight(promised, "balance-promised-value")}
            </div>
          </div>
          <span className="balance-instrument-fulcrum" aria-hidden="true" />
        </div>
      )}
      {children}
    </section>
  );
}
