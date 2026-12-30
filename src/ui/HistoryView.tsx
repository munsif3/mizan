import { monthLabel } from "../domain/dates";
import type { ApartTotal, HistoryRow } from "../domain/summary";
import type { EfficiencyPlan } from "../domain/types";
import { ApartFigures } from "./ApartFigures";
import { Button, Disclosure, EmptyState, MoneyValue } from "./bits";

const percentOf = (value: number, digits = 1) => `${value.toFixed(digits)}%`;

export function HistoryView({
  rows,
  apart = [],
  currentMonth,
  runningMonth,
  targetSaveRate,
  money,
  percent = percentOf,
  financialValuesHidden = false,
  efficiencyPlans,
  onSelectMonth,
}: {
  rows: HistoryRow[];
  /** Undertakings kept out of every figure here. */
  apart?: ApartTotal[];
  currentMonth: string;
  /** The month that has not finished; its rate can still move. */
  runningMonth?: string;
  targetSaveRate: number;
  money: (value: number) => string;
  percent?: (value: number, digits?: number) => string;
  financialValuesHidden?: boolean;
  efficiencyPlans: EfficiencyPlan[];
  onSelectMonth?: (month: string) => void;
}) {
  const sorted = [...rows].sort((a, b) => a.month.localeCompare(b.month));
  const chartRows = sorted.slice(-12);
  const known = rows.filter((row) => row.known);
  const best = [...known].sort((a, b) => b.rate - a.rate || a.month.localeCompare(b.month))[0];
  const current = rows.find((row) => row.month === currentMonth);
  const averageRate = known.length ? known.reduce((sum, row) => sum + row.rate, 0) / known.length : 0;
  // The tallest thing drawn fills the chart, so ordinary months are not squashed under an empty 100%.
  const scale = Math.min(100, Math.max(10, targetSaveRate, ...chartRows.filter((row) => row.known).map((row) => row.rate)) * 1.15);
  const verifiedPlans = efficiencyPlans.filter((plan) => plan.state === "verified" && plan.outcome);
  const currentOutcomes = current
    ? verifiedPlans.filter((plan) => plan.outcome?.month === current.month)
    : [];

  if (!rows.length) {
    return (
      <EmptyState eyebrow="History" title="Your monthly trend starts with activity">
        <p>Import or add transactions to build a month-by-month view.</p>
      </EmptyState>
    );
  }

  const rate = (value: number, digits?: number) => <MoneyValue formatted={percent(value, digits)} hidden={financialValuesHidden} />;
  const amount = (value: number) => <MoneyValue formatted={money(value)} hidden={financialValuesHidden} currency="small" />;
  const running = currentMonth === runningMonth;

  return (
    <div className="history-view">
      <section className="history-chart-panel">
        <div className="history-heading">
          {current ? (
            <>
              <strong className={current.known && current.rate >= targetSaveRate ? "good-text" : ""}>{current.known ? rate(current.rate) : "Not known yet"}</strong>
              <p>{monthLabel(current.month)} save rate{running && current.known ? " so far" : ""}</p>
            </>
          ) : (
            <>
              <strong>No data</strong>
              <p>No recorded data for {monthLabel(currentMonth)}.</p>
            </>
          )}
        </div>

        <figure className="history-chart" aria-label={financialValuesHidden ? "Monthly save-rate chart. Financial values hidden." : `Monthly save-rate chart. Target ${percent(targetSaveRate, 0)}.`}>
          <div className="history-chart-plot" data-count={chartRows.length > 6 ? "many" : "few"}>
            <div className="history-target">
              <div className="history-target-line" style={{ bottom: financialValuesHidden ? "0%" : `${Math.max(0, Math.min(100, targetSaveRate / scale * 100))}%` }} />
            </div>
            {chartRows.map((row) => (
              <button
                type="button"
                className={`history-bar ${row.month === currentMonth ? "selected" : ""} ${row.month === runningMonth ? "running" : ""} ${row.known ? "" : "unknown"}`}
                aria-label={`${monthLabel(row.month)} save rate ${!row.known ? "not known yet" : financialValuesHidden ? "financial value hidden" : percent(row.rate)}${row.month === runningMonth ? " so far" : ""}${row.month === currentMonth ? ", selected" : ""}`}
                aria-pressed={row.month === currentMonth}
                onClick={() => onSelectMonth?.(row.month)}
                key={row.month}
              >
                <span className="history-bar-track">
                  <span className="history-bar-value" style={{ height: !row.known ? "12%" : financialValuesHidden ? "3%" : `${Math.max(3, Math.min(100, row.rate / scale * 100))}%` }}>
                    {!row.known ? <b>?</b> : !financialValuesHidden && <b>{percent(row.rate, 0)}</b>}
                  </span>
                </span>
                <small>{monthLabel(row.month).charAt(0)}<span>{monthLabel(row.month).slice(1, 3)}</span></small>
              </button>
            ))}
          </div>
          <figcaption>
            <span className="history-target-key" aria-hidden="true" />
            You promised {rate(targetSaveRate, 0)}.
            {best && <> Average {rate(averageRate)}, best {monthLabel(best.month)} at {rate(best.rate)}.</>}
            {known.length < rows.length && <> {rows.length - known.length} month{rows.length - known.length === 1 ? " isn't" : "s aren't"} known yet: pay is missing, or too much is unsorted.</>}
          </figcaption>
        </figure>
      </section>

      {current ? (
        <section className="selected-month-detail">
          <h2>{monthLabel(current.month)}{running ? " so far" : ""}</h2>
          <dl className="selected-month-metrics">
            <div><dt>Income</dt><dd>{amount(current.income)}</dd></div>
            <div><dt>Spend</dt><dd>{amount(current.spend)}</dd></div>
            <div><dt>Saved</dt><dd>{current.known ? amount(current.saved) : "Not known yet"}</dd></div>
            {current.assetValue > 0 && <div><dt>Asset value</dt><dd>{amount(current.assetValue)}</dd></div>}
          </dl>
          {(current.oneOffIncome > 0 || current.protectedIncome > 0) && (
            <p className="history-income-notes">
              {current.oneOffIncome > 0 ? <><MoneyValue formatted={money(current.oneOffIncome)} hidden={financialValuesHidden} /> one-off</> : ""}
              {current.oneOffIncome > 0 && current.protectedIncome > 0 ? " · " : ""}
              {current.protectedIncome > 0 ? <><MoneyValue formatted={money(current.protectedIncome)} hidden={financialValuesHidden} /> protected</> : ""}
            </p>
          )}
          {currentOutcomes.length > 0 && (
            <div className="efficiency-history-marker">
              {currentOutcomes.map((plan) => (
                <small key={plan.id}>
                  Efficiency outcome · {plan.subjectLabel}: <MoneyValue formatted={money(plan.outcome!.observedMonthlyReduction)} hidden={financialValuesHidden} /> observed reduction · {plan.outcome!.result.replaceAll("_", " ")}
                </small>
              ))}
              <em>Informational comparison only; not added to saved or save-rate figures.</em>
            </div>
          )}
        </section>
      ) : (
        <EmptyState eyebrow="Selected month" title={`No recorded data for ${monthLabel(currentMonth)}`} compact>
          <p>Choose a recorded month from the chart or add activity to this month.</p>
        </EmptyState>
      )}

      {apart.length > 0 && (
        <section className="history-apart" aria-label="Kept apart from your promise">
          <h2>Kept apart from your promise</h2>
          {apart.map((row) => (
            <div key={row.key}>
              <h3>{row.name}</h3>
              <ApartFigures row={row} money={money} hidden={financialValuesHidden} />
            </div>
          ))}
        </section>
      )}

      <Disclosure title="Monthly records" summary="Income, spend, saved, and save rate for every recorded month">
        <div className="history-record-list">
          {sorted.map((row) => (
            <Button
              variant="ghost"
              type="button"
              className={`history-record-button ${row.month === currentMonth ? "selected" : ""}`.trim()}
              aria-current={row.month === currentMonth ? "date" : undefined}
              onClick={() => onSelectMonth?.(row.month)}
              key={row.month}
            >
              <strong>{monthLabel(row.month)}</strong>
              <span>Income <MoneyValue formatted={money(row.income)} hidden={financialValuesHidden} /></span>
              <span>Spend <MoneyValue formatted={money(row.spend)} hidden={financialValuesHidden} /></span>
              {row.known ? (
                <>
                  <span>Saved <MoneyValue formatted={money(row.saved)} hidden={financialValuesHidden} /></span>
                  <b className={row.rate >= targetSaveRate ? "good-text" : "bad-text"}><MoneyValue formatted={percent(row.rate)} hidden={financialValuesHidden} /></b>
                </>
              ) : <span>Not known yet</span>}
            </Button>
          ))}
        </div>
      </Disclosure>
    </div>
  );
}
