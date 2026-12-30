import type { ComponentProps } from "react";
import { lazy, Suspense, useMemo, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import type { PhoneReading } from "../app/usePhone";
import { monthCompletenessLabel } from "../domain/accountCoverage";
import { dayLabel, fullMonthLabel, monthName } from "../domain/dates";
import type { EfficiencyPlanInput } from "../domain/efficiency";
import { closeQuestions, type MonthlyCloseState } from "../domain/monthlyClose";
import { phoneAccountName } from "../domain/phoneTexts";
import type { MonthSummary } from "../domain/summary";
import type { EfficiencyOpportunity, EfficiencyPlan, MonthlyCloseStep } from "../domain/types";
import { Button, MoneyValue } from "./bits";
import { CatchUpView } from "./CatchUpView";
import { closeBlockers, useHomeViewModel, type HomeViewProps } from "./HomeView";
import { MissingAnswers } from "./MissingAnswers";
import { MonthlyReceipt } from "./MonthlyReceipt";
import { SortView } from "./SortView";

const EfficiencyReviewModal = lazy(async () => {
  const module = await import("./EfficiencyModal");
  return { default: module.EfficiencyReviewModal };
});

type ClosePage = "upload" | "questions" | "read" | "receipt";
const PAGES: readonly ClosePage[] = ["upload", "questions", "read"];

export interface MonthlyCloseProps {
  state: MonthlyCloseState;
  /** Balance's own view of the month being closed. */
  home: HomeViewProps;
  catchUpProps: ComponentProps<typeof CatchUpView>;
  sortProps: ComponentProps<typeof SortView>;
  /** This phone's bank texts, to check the finished month against. Absent in a browser. */
  phone?: PhoneReading | null;
  onOpenPhone?: () => void;
  plans: EfficiencyPlan[];
  onSaveEfficiencyDecision: (opportunity: EfficiencyOpportunity, input: EfficiencyPlanInput) => EfficiencyPlan;
  onAnswer: (stepsCompleted: MonthlyCloseStep[], sortedCount: number, committedPlanId?: string) => Promise<void>;
  onBack: () => void;
}

function pageFor(state: MonthlyCloseState): ClosePage {
  if (state.stage === "closed") return "receipt";
  return state.stage === "wait" ? "upload" : state.stage;
}

function movementSentence(row: MonthSummary["movementRows"][number], comparable: boolean, money: (value: number) => string): string {
  if (!comparable) return `${row.name}: ${money(row.value)}.`;
  if (row.delta === 0) return `${row.name} is unchanged, at ${money(row.value)}.`;
  return `${row.name} is ${row.delta > 0 ? "up" : "down"} ${money(Math.abs(row.delta))}, at ${money(row.value)}.`;
}

/** One finished month, start to finish: the page shown is whatever is still unanswered. */
export function MonthlyClose({
  state,
  home,
  catchUpProps,
  sortProps,
  phone,
  onOpenPhone,
  plans,
  onSaveEfficiencyDecision,
  onAnswer,
  onBack,
}: MonthlyCloseProps) {
  const { summary, money, percent = (value: number, digits = 1) => `${value.toFixed(digits)}%`, financialValuesHidden = false, efficiency } = home;
  const { record, completeness } = state;
  const model = useHomeViewModel(home);
  // A page stays put while it is being answered, so the last answer can still be undone.
  const [page, setPage] = useState<ClosePage>(() => pageFor(state));
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState<EfficiencyOpportunity | null>(null);
  const [committedPlanId, setCommittedPlanId] = useState(record?.committedPlanId);

  // The questions are fixed when the sitting starts. Answering one must not
  // promote another from the tail, or "a few questions" never ends.
  const asked = useRef(closeQuestions(sortProps.queue, summary.totalSpend));
  const askedMerchants = useMemo(() => new Set(asked.current.map((item) => item.merchant)), []);
  const remaining = sortProps.queue.filter((item) => askedMerchants.has(item.merchant));
  const questionsLeft = remaining.length + sortProps.transferCandidates.length;
  const rows = (items: readonly { count: number }[]) => items.reduce((total, item) => total + item.count, 0);
  const startingSortedCount = useRef(record?.sortedCount ?? 0);
  const sortedCount = startingSortedCount.current + Math.max(0, rows(asked.current) - rows(remaining));

  const month = monthName(state.month);
  const known = summary.promise.verdict !== "unknown";
  const committedPlan = plans.find((plan) => plan.id === committedPlanId);

  async function answer(steps: MonthlyCloseStep[], next: ClosePage) {
    setBusy(true);
    try {
      await onAnswer([...new Set([...(record?.stepsCompleted ?? []), ...steps])], sortedCount, committedPlanId);
      setPage(next);
    } catch {
      // The sync chip and workspace notice already say the save failed; stay here to retry.
    } finally {
      setBusy(false);
    }
  }

  if (page === "receipt") {
    return (
      <MonthlyReceipt
        month={state.month}
        saved={known ? summary.projectedSaved : null}
        saveRate={summary.projectedSaveRate}
        sortedCount={sortedCount}
        provisionalReason={completeness.complete ? "" : monthCompletenessLabel(completeness)}
        committedMonthlySavings={committedPlan?.targetMonthlySavings ?? 0}
        nextDate={state.nextDate}
        money={money}
        percent={percent}
        financialValuesHidden={financialValuesHidden}
        solo={model.solo}
        onBack={onBack}
      />
    );
  }

  const readRows = [...summary.movementRows]
    .filter((row) => row.value > 0 || row.delta !== 0)
    .sort((left, right) => Math.abs(right.delta) - Math.abs(left.delta))
    .slice(0, 3);
  const opportunity = efficiency?.topOpportunities[0];
  const blockers = closeBlockers(model);
  const unexplained = phone?.questions.filter((gap) => gap.before.startsWith(state.month)).length ?? 0;
  const uncharged = phone?.neverCharged(state.month) ?? [];

  return (
    <div className="monthly-close-view">
      <header className="monthly-close-header">
        <div className="monthly-close-progress" role="img" aria-label={`Step ${PAGES.indexOf(page) + 1} of 3`}>
          {PAGES.map((item, index) => (
            <span key={item} className={index < PAGES.indexOf(page) ? "filled" : item === page ? "active" : "hollow"} />
          ))}
        </div>
        <Button variant="ghost" onClick={onBack}>Finish later</Button>
      </header>

      {page === "upload" && (
        <section className="monthly-close-step-panel">
          <CatchUpView {...catchUpProps} />
          <div className="monthly-close-step-actions">
            {completeness.complete ? (
              <Button variant="primary" disabled={busy} onClick={() => void answer(["catch-up"], questionsLeft ? "questions" : "read")}>
                Continue <ArrowRight size={17} aria-hidden="true" />
              </Button>
            ) : (
              <>
                <Button variant="secondary" disabled={busy} onClick={() => void answer(["catch-up"], questionsLeft ? "questions" : "read")}>
                  Continue without them
                </Button>
                <span>{month} stays marked provisional until every account is covered.</span>
              </>
            )}
          </div>
        </section>
      )}

      {page === "questions" && (
        <section className="monthly-close-step-panel">
          {questionsLeft > 0 ? <SortView {...sortProps} queue={remaining} /> : (
            <div className="monthly-close-step-heading">
              <h1 className="mz-display-l">That was the last question.</h1>
              {sortProps.undoLabel && (
                <button type="button" className="link-button" onClick={sortProps.onUndo}>Undo the last answer</button>
              )}
            </div>
          )}
          <div className="monthly-close-step-actions">
            <Button variant={questionsLeft ? "secondary" : "primary"} disabled={busy} onClick={() => void answer(["sort"], "read")}>
              {questionsLeft ? "Leave the rest" : "Continue"} <ArrowRight size={17} aria-hidden="true" />
            </Button>
            {questionsLeft > 0 && <span>They already count in {month}&apos;s total, and stay in Sort.</span>}
          </div>
        </section>
      )}

      {page === "read" && (
        <section className="monthly-close-read monthly-close-step-panel" aria-labelledby="monthly-close-title">
          <div className="monthly-close-step-heading">
            <span className="mz-eyebrow">{fullMonthLabel(state.month)}</span>
            <h1 id="monthly-close-title" className="mz-display-l">
              {known ? (
                <>
                  You {summary.projectedSaved < 0 ? "overspent by" : "saved"}{" "}
                  <MoneyValue formatted={money(Math.abs(summary.projectedSaved))} hidden={financialValuesHidden} />.
                </>
              ) : `What ${month} saved isn't known yet.`}
            </h1>
            {!completeness.complete && <p className="mz-body">Provisional: {monthCompletenessLabel(completeness)}.</p>}
          </div>

          {blockers.map((item) => item.target.kind === "button" && (
            <div className="monthly-close-blocker" key={item.id}>
              <span>{item.title} to make this exact.</span>
              <Button variant="secondary" onClick={item.target.onSelect}>{item.target.label}</Button>
            </div>
          ))}

          {unexplained > 0 && (
            <div className="monthly-close-blocker">
              <span>
                {unexplained} movement{unexplained === 1 ? "" : "s"} in {month} {unexplained === 1 ? "has" : "have"} no text and no statement row.
              </span>
              <Button variant="secondary" onClick={onOpenPhone}>Look at {unexplained === 1 ? "it" : "them"}</Button>
            </div>
          )}

          <dl className="monthly-close-figures">
            <div><dt>Came in</dt><dd><MoneyValue formatted={money(summary.incomeTotal)} hidden={financialValuesHidden} /></dd></div>
            <div><dt>Went out</dt><dd><MoneyValue formatted={money(summary.totalSpend)} hidden={financialValuesHidden} /></dd></div>
            <div><dt>Save rate</dt><dd>{known ? percent(summary.projectedSaveRate) : "Not known yet"}, promised {percent(summary.targetSaveRate, 0)}</dd></div>
            {summary.apart.map((row) => (
              <div key={row.key}><dt>{row.name}, kept apart</dt><dd><MoneyValue formatted={money(row.paid)} hidden={financialValuesHidden} /></dd></div>
            ))}
          </dl>
          <MissingAnswers model={model} />

          {readRows.length > 0 && (
            <div className="monthly-close-movement-list">
              {readRows.map((row) => <p key={row.key}>{movementSentence(row, Boolean(summary.previousMonth), money)}</p>)}
            </div>
          )}

          {uncharged.length > 0 && (
            <div className="monthly-close-movement-list">
              {uncharged.map((entry) => (
                <p key={entry.id}>
                  {entry.place || phoneAccountName(entry)}, {dayLabel(entry.date)}: a text said{" "}
                  <MoneyValue
                    formatted={entry.settledCents === null ? `${entry.currency} ${entry.cents / 100}` : money(entry.settledCents / 100)}
                    hidden={financialValuesHidden}
                  />, but the statement never charged it. It isn&apos;t counted.
                </p>
              ))}
            </div>
          )}

          {committedPlan ? (
            <p className="monthly-close-decision mz-body">Decided for next month: <strong>{committedPlan.subjectLabel}</strong>.</p>
          ) : opportunity && (
            <article className="monthly-close-opportunity">
              <span className="monthly-close-label">One thing you could change</span>
              <h2 className="mz-display-s">{opportunity.subjectLabel}</h2>
              <p>{opportunity.evidence[0] ?? "A change is worth looking at against the household baseline."}</p>
              <Button variant="secondary" onClick={() => setReviewing(opportunity)}>Review and decide</Button>
            </article>
          )}

          <div className="monthly-close-step-actions">
            <Button variant="primary" disabled={busy} onClick={() => void answer(["catch-up", "sort", "read", "decide"], "receipt")}>
              Close {month}
            </Button>
            {!committedPlan && opportunity && <span>Changing nothing this month is a fine answer.</span>}
          </div>
        </section>
      )}

      {reviewing && (
        <Suspense fallback={null}>
          <EfficiencyReviewModal
            opportunity={reviewing}
            existingPlan={plans.find((plan) => plan.id === reviewing.planId)}
            contextMonth={summary.month}
            todayMonth={summary.month}
            money={money}
            onSave={(input) => {
              setCommittedPlanId(onSaveEfficiencyDecision(reviewing, input).id);
              setReviewing(null);
            }}
            onClose={() => setReviewing(null)}
          />
        </Suspense>
      )}
    </div>
  );
}
